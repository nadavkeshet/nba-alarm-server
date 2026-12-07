"""Database helpers that live outside the request handlers.

- Callbacks monitor.py uses to reach the database: every user's radar
  settings, alarm deactivation, dead-token cleanup, notification history,
  the user's language and the fired-alert dedup log. main.py wires them in with register_db_*(), so
  monitor.py never imports main.
- Token migration for /register-token, and the startup cleanup.

All of them return quietly when the database is not configured, and none
raises: an error is logged, or a read answers with a safe default, so a
database hiccup never kills a monitor thread.
"""
import logging
from datetime import datetime, timedelta, UTC

from sqlalchemy import or_, text
from sqlalchemy.orm import Session

import db
import team_names_he
from basketball_leagues import _split_leagues
from db import (
    Alarm,
    CalendarSubscriptionDB,
    FavoriteLeagueDB,
    FavoritePlayerDB,
    FavoriteTeamDB,
    FiredAlertDB,
    NotificationHistoryDB,
    SoccerHistoricPrefDB,
    UserPreferenceDB,
)
from monitor import _alert_day, hydrate_fired_alerts


log = logging.getLogger("nba_monitor")


def _get_all_users_for_radar() -> list[dict]:
    """
    Return [{token, channel, prefs}] for every user that has any favorites
    or passive monitoring configured.  Called by the radar on every tick.

    Uses 3 bulk queries + Python grouping — never opens more than 1 DB session.
    """
    if db.engine is None:
        return []
    try:
        with Session(db.engine) as session:
            all_players: list[FavoritePlayerDB]  = session.query(FavoritePlayerDB).all()
            all_teams:   list[FavoriteTeamDB]    = session.query(FavoriteTeamDB).all()
            all_leagues: list[FavoriteLeagueDB]  = session.query(FavoriteLeagueDB).all()
            all_prefs:   list[UserPreferenceDB]  = session.query(UserPreferenceDB).all()

        # Group by token in Python — no extra DB round-trips
        players_by_token: dict[str, list] = {}
        for p in all_players:
            players_by_token.setdefault(p.user_token, []).append(p)

        teams_by_token: dict[str, list] = {}
        for t in all_teams:
            teams_by_token.setdefault(t.user_token, []).append(t)

        leagues_by_token: dict[str, list] = {}
        for lg in all_leagues:
            leagues_by_token.setdefault(lg.user_token, []).append(lg)

        prefs_by_token: dict[str, UserPreferenceDB] = {p.user_token: p for p in all_prefs}

        all_tokens = set(players_by_token) | set(teams_by_token) | set(leagues_by_token) | set(prefs_by_token)

        users: list[dict] = []
        for token in all_tokens:
            players = players_by_token.get(token, [])
            teams   = teams_by_token.get(token, [])
            leagues = leagues_by_token.get(token, [])
            pref    = prefs_by_token.get(token)

            # Paused favorites (the ON/OFF switch in the app) are left out, as
            # paused leagues are below: the radar treats them as non-favorites.
            fav_players = {
                p.target_id: {
                    "name":        p.target_name or "",
                    "league":       (p.league or "nba"),
                    "total_pts":   p.total_pts,
                    "early_pts_q": p.early_pts_q,
                    "early_pts":   p.early_pts,
                    "td_watch":       bool(p.td_watch),
                    "alert_type":     p.alert_type or "silent",
                    "broadcast_only": getattr(p, 'broadcast_only', False),
                }
                for p in players if not getattr(p, 'paused', False)
            }
            fav_teams = [
                team_names_he.with_team_name_he({
                    "team_id":        t.team_id,
                    "team_name":      t.team_name or "",
                    "league":         (t.league or "nba"),
                    "max_diff":       t.score_gap or 5,
                    "start_quarter":  t.start_quarter or 4,
                    "alert_type":     t.alert_type or "silent",
                    "broadcast_only":  getattr(t, 'broadcast_only', False),
                    "notify_at_start": getattr(t, 'notify_at_start', False),
                })
                for t in teams if not getattr(t, 'paused', False)
            ]
            fav_leagues = [
                {
                    "league":          lg.league,
                    "max_diff":        lg.score_gap or 5,
                    "start_quarter":   lg.start_quarter or 4,
                    "alert_type":      lg.alert_type or "silent",
                    "notify_at_start": getattr(lg, 'notify_at_start', False),
                    "paused":          getattr(lg, 'paused', False),
                }
                for lg in leagues if not getattr(lg, 'paused', False)
            ]
            radar_cfg = {
                "enabled":       pref.radar_enabled       if pref else False,
                "max_diff":      pref.radar_gap           if pref else 5,
                "start_quarter": pref.radar_start_q       if pref else 4,
                "alert_type":    pref.alert_type          if pref else "silent",
                "leagues":       _split_leagues(pref.radar_leagues if pref else None),
            }
            hist_cfg = {
                "enabled":    pref.historical_mode_enabled if pref else False,
                "alert_type": pref.hist_alert_type         if pref else "silent",
                "categories": {
                    "scoring_40_half":    pref.hist_scoring_40_half if pref else False,
                    "threes_11":          pref.hist_threes_11       if pref else False,
                    "quad_double_threat": pref.hist_quad_double     if pref else False,
                },
            }

            # Sound channel: read from DB per user
            channel = pref.sound_channel if pref and hasattr(pref, 'sound_channel') and pref.sound_channel else "classic_alarm"
            lang = pref.language if pref and hasattr(pref, 'language') and pref.language else "en"

            users.append({
                "token":   token,
                "channel": channel,
                "language": lang,
                "prefs": {
                    "FavoritePlayers": fav_players,
                    "FavoriteTeams":   fav_teams,
                    "FavoriteLeagues": fav_leagues,
                    "GlobalGameRadar": radar_cfg,
                    "HistoricalMode":  hist_cfg,
                },
            })
        return users
    except Exception as exc:
        log.error("_get_all_users_for_radar failed: %s", exc)
        return []


def _deactivate_db_alarm(target_id: str) -> None:
    """Set is_active=False for all active Alarm rows matching target_id."""
    if db.engine is None:
        return
    try:
        with Session(db.engine) as session:
            rows = (
                session.query(Alarm)
                       .filter(Alarm.is_active.is_(True), Alarm.target_id == target_id)
                       .all()
            )
            for row in rows:
                row.is_active = False
            session.commit()
    except Exception as exc:
        log.error("DB: deactivation failed for %s: %s", target_id, exc)


# Register the callback so monitor.py threads can deactivate DB records after firing


def _invalidate_push_token(push_token: str) -> None:
    """
    Called when Firebase returns UnregisteredError for a token.

    NON-DESTRUCTIVE: only deactivates active Alarm rows so they are not
    retried against a dead token.  FavoriteTeamDB, FavoritePlayerDB, and
    UserPreferenceDB are intentionally preserved — FCM tokens rotate
    silently (reinstall, OS refresh), and deleting preference data would
    cause permanent data loss for the user.  When the user reopens the app
    and registers a new token, _migrate_token re-keys all rows to the fresh
    token so nothing is lost.
    """
    if db.engine is None or not push_token:
        return
    try:
        with Session(db.engine) as session:
            deactivated = (
                session.query(Alarm)
                .filter(Alarm.user_token == push_token, Alarm.is_active.is_(True))
                .update({"is_active": False})
            )
            session.commit()
        log.warning(
            "FCM: token invalidated %s – deactivated %d alarm(s). "
            "Favorites and preferences preserved for token re-association.",
            push_token[-8:], deactivated,
        )
    except Exception as exc:
        log.error("DB: _invalidate_push_token failed – %s", exc)


def _save_notification(user_token: str, title: str, body: str) -> None:
    """Save a sent notification to history for Trophy Room."""
    if db.engine is None:
        return
    try:
        with Session(db.engine) as session:
            session.add(NotificationHistoryDB(
                user_token=user_token, title=title, body=body,
            ))
            session.commit()
    except Exception as exc:
        log.error("DB: save notification history failed – %s", exc)


def _get_user_language_from_db(push_token: str) -> str:
    if db.engine is None:
        return "en"
    try:
        with Session(db.engine) as session:
            pref = session.get(UserPreferenceDB, push_token)
            if pref and hasattr(pref, 'language') and pref.language:
                return pref.language
    except Exception as exc:
        log.warning("user language DB read failed, using English: %s", exc)
    return "en"


def _migrate_token(old_token: str, new_token: str) -> None:
    """
    Re-key all user data from old_token to new_token.
    Called by /register-token when the frontend sends an old_token alongside
    a fresh FCM token (i.e. after token rotation detected by onTokenRefresh).

    Uses raw SQL UPDATE for UserPreferenceDB because its PK is user_token
    and SQLAlchemy ORM does not support in-place PK changes.
    """
    if db.engine is None or not old_token or not new_token or old_token == new_token:
        return
    try:
        with Session(db.engine) as session:
            session.query(FavoritePlayerDB).filter_by(user_token=old_token).update(
                {"user_token": new_token}, synchronize_session=False
            )
            session.query(FavoriteTeamDB).filter_by(user_token=old_token).update(
                {"user_token": new_token}, synchronize_session=False
            )
            session.query(Alarm).filter(Alarm.user_token == old_token).update(
                {"user_token": new_token}, synchronize_session=False
            )
            session.query(CalendarSubscriptionDB).filter_by(user_token=old_token).update(
                {"user_token": new_token}, synchronize_session=False
            )
            # SoccerHistoricPrefDB also has user_token as PK — same raw-SQL +
            # conflict handling as user_preferences below.
            if session.get(SoccerHistoricPrefDB, new_token) is None:
                session.execute(
                    text("UPDATE soccer_historic_prefs SET user_token = :new WHERE user_token = :old"),
                    {"new": new_token, "old": old_token},
                )
            else:
                session.execute(
                    text("DELETE FROM soccer_historic_prefs WHERE user_token = :old"),
                    {"old": old_token},
                )
            # UserPreferenceDB has user_token as primary key — update via raw SQL.
            # If new_token already has a prefs row (fresh install wrote one first),
            # the old orphaned row is deleted to avoid a PK conflict.
            existing_new = session.get(UserPreferenceDB, new_token)
            if existing_new is None:
                session.execute(
                    text("UPDATE user_preferences SET user_token = :new WHERE user_token = :old"),
                    {"new": new_token, "old": old_token},
                )
            else:
                session.execute(
                    text("DELETE FROM user_preferences WHERE user_token = :old"),
                    {"old": old_token},
                )
            session.commit()
        log.info("DB: token migrated ...%s → ...%s", old_token[-8:], new_token[-8:])
    except Exception as exc:
        log.error("DB: _migrate_token failed – %s", exc)


def _persist_fired_alert(key: str) -> None:
    """
    Upsert a fired-alert key into PostgreSQL.
    Called by _fire_once immediately after adding the key to the in-memory set,
    so the record survives a server restart during the same UTC day.
    """
    if db.engine is None:
        return
    try:
        with Session(db.engine) as session:
            existing = session.get(FiredAlertDB, key)
            if existing is None:
                session.add(FiredAlertDB(key=key, fired_at=datetime.now(UTC)))
                session.commit()
    except Exception as exc:
        log.warning("DB: _persist_fired_alert failed for %s: %s", key, exc)


def _check_fired_alert_in_db(key: str) -> bool:
    """Return True if this key was already fired today (exists in FiredAlertDB)."""
    if db.engine is None:
        return False
    try:
        with Session(db.engine) as session:
            return session.get(FiredAlertDB, key) is not None
    except Exception:
        return False


def _load_fired_alerts_from_db() -> None:
    """
    At startup: load today's fired-alert keys from DB into the in-memory set,
    then delete rows from previous days (they're no longer needed).
    """
    if db.engine is None:
        return
    try:
        # The alert day, so a restart after Eastern midnight still remembers
        # what a late game already sent (see monitor._ALERT_DAY_ROLLOVER).
        today_prefix = _alert_day()
        with Session(db.engine) as session:
            rows = session.query(FiredAlertDB).all()
            today_keys  = {r.key for r in rows if r.key.startswith(today_prefix)}
            stale_keys  = [r.key for r in rows if not r.key.startswith(today_prefix)]
            if stale_keys:
                session.query(FiredAlertDB).filter(
                    FiredAlertDB.key.in_(stale_keys)
                ).delete(synchronize_session=False)
                session.commit()
        hydrate_fired_alerts(today_keys)
        log.info(
            "STARTUP: fired-alerts hydrated – %d keys loaded, %d stale rows deleted.",
            len(today_keys), len(stale_keys),
        )
    except Exception as exc:
        log.error("DB: _load_fired_alerts_from_db failed – %s", exc)


def _purge_old_alarms() -> None:
    """Delete inactive alarms older than 7 days to keep the table lean."""
    if db.engine is None:
        return
    try:
        cutoff = datetime.now(UTC) - timedelta(days=7)
        with Session(db.engine) as session:
            deleted = (
                session.query(Alarm)
                .filter(Alarm.is_active.is_(False))
                .filter(Alarm.created_at < cutoff)
                .delete(synchronize_session=False)
            )
            session.commit()
        if deleted:
            log.info("STARTUP: purged %d old inactive alarm(s).", deleted)
    except Exception as exc:
        log.error("DB: _purge_old_alarms failed – %s", exc)


def _cleanup_prefixed_alarms() -> None:
    """
    One-time migration: expire any active alarms whose game_id or target_id
    still has a canonical source prefix (bsd-* or s365-*).

    These were stored before the _resolve_monitor_game_id fix was deployed.
    The alarm poller works with bare 365scores numeric IDs and can never match
    a prefixed ID, so these alarms would never fire and would linger in the
    user's list until their game_date passes.
    """
    if db.engine is None:
        return
    try:
        with Session(db.engine) as session:
            stale = (
                session.query(Alarm)
                .filter(
                    Alarm.is_active.is_(True),
                    or_(
                        Alarm.game_id.like("bsd-%"),
                        Alarm.game_id.like("s365-%"),
                        Alarm.target_id.like("bsd-%"),
                        Alarm.target_id.like("s365-%"),
                    ),
                )
                .all()
            )
            count = len(stale)
            for row in stale:
                row.is_active = False
            if count:
                session.commit()
                log.info("STARTUP: expired %d pre-fix alarm(s) with canonical game_ids.", count)
    except Exception as exc:
        log.error("DB: _cleanup_prefixed_alarms failed – %s", exc)
