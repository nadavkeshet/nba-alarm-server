"""A user's alarms as the Active screen shows them, cancelling them, and
the alert history (Trophy Room)."""
import logging

from fastapi import APIRouter, HTTPException
from sqlalchemy.orm import Session

import db
from db import (
    Alarm,
    FavoritePlayerDB,
    FavoriteTeamDB,
    NotificationHistoryDB,
    SoccerAlarmDB,
    SoccerFavoriteCompetitionDB,
    SoccerFavoritePlayerDB,
    SoccerFavoriteTeamDB,
    UserPreferenceDB,
)
import team_names_he
from basketball_leagues import _alarm_team_logos, _split_leagues, _team_logo_for_abbr
from monitor import (
    cancel_game_alarm,
    cancel_player_alarm,
    get_active_alarms,
    get_active_player_alarms,
    get_radar_status,
)


log = logging.getLogger("nba_monitor")
router = APIRouter()


@router.get("/active-monitors")
def active_monitors(user_token: str = ""):
    # Safe defaults returned on any error so the app never gets a 500
    _empty_response = {
        "game_alarms":   [],
        "player_alarms": [],
        "db_alarms":     [],
        "soccer_alarms": [],
        "global_radar":  {"enabled": False, "running": False, "max_diff": 5, "start_quarter": 4},
        "favorite_teams":   [],
        "favorite_players": {},
        "historical_mode":  {"enabled": False, "categories": {
            "scoring_40_half": False, "threes_11": False, "quad_double_threat": False,
        }},
    }

    try:
        # Filter in-memory alarms by token when one is provided
        game_alarms   = get_active_alarms()
        player_alarms = get_active_player_alarms()
        if user_token:
            game_alarms   = [a for a in game_alarms   if a.get("push_token") == user_token]
            player_alarms = [a for a in player_alarms if a.get("push_token") == user_token]

        # All user-specific data read from DB, keyed by token.
        # Never read from the shared JSON prefs file — that file is a single-user
        # cache and would leak one user's favorites to every other user.
        db_alarms:      list[dict] = []
        fav_teams:      list[dict] = []
        fav_players:    dict       = {}
        radar_cfg:      dict       = {"enabled": False, "max_diff": 5, "start_quarter": 4}
        hist_cfg:       dict       = {
            "enabled": False,
            "categories": {
                "scoring_40_half": False, "threes_11": False, "quad_double_threat": False,
            },
        }

        if db.engine is not None and user_token:
            try:
                with Session(db.engine) as session:
                    # One query per table — all filtered by this user's token
                    alarm_rows  = (
                        session.query(Alarm)
                               .filter(Alarm.user_token == user_token, Alarm.is_active.is_(True))
                               .all()
                    )
                    player_rows = session.query(FavoritePlayerDB).filter_by(user_token=user_token).all()
                    team_rows   = session.query(FavoriteTeamDB).filter_by(user_token=user_token).all()
                    pref        = session.get(UserPreferenceDB, user_token)

                    # Build all dicts INSIDE the session so ORM attributes are never detached
                    db_alarms = [
                        {
                            "alarm_id":        r.id,
                            "target_id":       r.target_id,
                            "target_name":     r.target_name or r.target_id,
                            "condition_type":  r.condition_type,
                            "threshold":       r.threshold,
                            "start_quarter":   r.start_quarter if r.start_quarter is not None else 4,
                            "home_team_id":    r.home_team_id or "",
                            "away_team_id":    r.away_team_id or "",
                            "home_logo":       _team_logo_for_abbr(r.home_team_id or ""),
                            "away_logo":       _team_logo_for_abbr(r.away_team_id or ""),
                            "league":          (getattr(r, 'league', None) or "nba"),
                            "notify_at_start": getattr(r, 'notify_at_start', False),
                            "game_date":       getattr(r, 'game_date', None) or "",
                            "_game_id":        r.game_id or r.target_id,
                        }
                        for r in alarm_rows
                    ]
                    fav_players = {
                        p.target_id: {
                            "name":        p.target_name or "",
                            "total_pts":   p.total_pts,
                            "early_pts_q": p.early_pts_q,
                            "early_pts":   p.early_pts,
                            "td_watch":    bool(p.td_watch),
                            "alert_type":  p.alert_type or "silent",
                            "paused":      getattr(p, 'paused', False),
                        }
                        for p in player_rows
                    }
                    fav_teams = [
                        team_names_he.with_team_name_he({
                            "team_id":        t.team_id,
                            "team_name":      t.team_name or "",
                            "max_diff":       t.score_gap or 5,
                            "start_quarter":  t.start_quarter or 4,
                            "alert_type":     t.alert_type or "silent",
                            "notify_at_start": getattr(t, 'notify_at_start', False),
                            "paused":          getattr(t, 'paused', False),
                        })
                        for t in team_rows
                    ]
                    if pref:
                        radar_cfg = {
                            "enabled":       pref.radar_enabled,
                            "max_diff":      pref.radar_gap,
                            "start_quarter": pref.radar_start_q,
                            "leagues":       _split_leagues(pref.radar_leagues),
                        }
                        hist_cfg = {
                            "enabled":    pref.historical_mode_enabled,
                            "categories": {
                                "scoring_40_half":    pref.hist_scoring_40_half,
                                "threes_11":          pref.hist_threes_11,
                                "quad_double_threat": pref.hist_quad_double,
                            },
                        }
            except Exception as db_err:
                log.error("DB error in active_monitors query: %s", db_err)
                # Degrade gracefully — return whatever was built before the error

        # Logos the abbreviation table can't resolve (many non-NBA teams) come
        # from the game itself: one upstream call per game, cached, so it runs
        # here rather than inside the DB session.
        for a in db_alarms:
            gid = a.pop("_game_id", None)
            if (a["home_team_id"] or a["away_team_id"]) and not (a["home_logo"] and a["away_logo"]):
                a["home_logo"], a["away_logo"] = _alarm_team_logos(
                    gid, a["home_team_id"], a["away_team_id"])

        # v3 soccer alarms — best-effort; never break the basketball path
        soccer_alarms: list[dict] = []
        if db.engine is not None and user_token:
            try:
                with Session(db.engine) as session:
                    rows = (
                        session.query(SoccerAlarmDB)
                               .filter(SoccerAlarmDB.user_token == user_token,
                                       SoccerAlarmDB.is_active.is_(True))
                               .order_by(SoccerAlarmDB.created_at.desc())
                               .limit(50)
                               .all()
                    )
                    soccer_alarms = [
                        {
                            "id":             r.id,
                            "alarm_type":     r.alarm_type,
                            "match_id":       r.match_id,
                            "competition_id": r.competition_id,
                            "player_id":      r.player_id,
                            "threshold":      r.threshold,
                            "alert_type":     r.alert_type,
                            "is_active":      r.is_active,
                            "config":         r.config or {},
                            "fired_at":       r.fired_at.isoformat() if r.fired_at else None,
                        }
                        for r in rows
                    ]
            except Exception as soccer_err:
                log.warning("DB error fetching soccer alarms: %s", soccer_err)

        # v3 soccer favorites — best-effort; failure must not break basketball
        soccer_fav_players: list[dict] = []
        soccer_fav_teams: list[dict]   = []
        soccer_fav_comps: list[dict]   = []
        if db.engine is not None and user_token:
            try:
                with Session(db.engine) as session:
                    p_rows = (session.query(SoccerFavoritePlayerDB)
                                     .filter(SoccerFavoritePlayerDB.user_token == user_token)
                                     .all())
                    soccer_fav_players = [{
                        "player_id":   r.player_id,
                        "player_name": r.player_name,
                        "team_id":     r.team_id,
                        "config":      r.config or {},
                        "alert_type":  r.alert_type,
                        "paused":      r.paused,
                    } for r in p_rows]

                    t_rows = (session.query(SoccerFavoriteTeamDB)
                                     .filter(SoccerFavoriteTeamDB.user_token == user_token)
                                     .all())
                    soccer_fav_teams = [{
                        "team_id":           r.team_id,
                        "team_name":         r.team_name,
                        "competition_id":    r.competition_id,
                        "drama_threshold":   r.drama_threshold,
                        "alert_type":        r.alert_type,
                        "paused":            r.paused,
                        "notify_at_kickoff": r.notify_at_kickoff,
                    } for r in t_rows]

                    c_rows = (session.query(SoccerFavoriteCompetitionDB)
                                     .filter(SoccerFavoriteCompetitionDB.user_token == user_token)
                                     .all())
                    soccer_fav_comps = [{
                        "competition_id":    r.competition_id,
                        "drama_threshold":   r.drama_threshold,
                        "alert_type":        getattr(r, "alert_type", None) or "silent",
                        "notify_at_kickoff": bool(getattr(r, "notify_at_kickoff", False)),
                        "paused":            bool(getattr(r, "paused", False)),
                    } for r in c_rows]
            except Exception as fav_err:
                log.warning("DB error fetching soccer favorites: %s", fav_err)

        return {
            "game_alarms":   game_alarms,
            "player_alarms": player_alarms,
            "db_alarms":     db_alarms,
            "soccer_alarms": soccer_alarms,
            "soccer_favorite_players":      soccer_fav_players,
            "soccer_favorite_teams":        soccer_fav_teams,
            "soccer_favorite_competitions": soccer_fav_comps,
            "global_radar": {
                **radar_cfg,
                "running": get_radar_status(),   # live thread status — not stored in DB
            },
            "favorite_teams":   fav_teams,
            "favorite_players": fav_players,
            "historical_mode":  hist_cfg,
        }

    except Exception as e:
        log.error("Error in active_monitors: %s", e)
        return _empty_response


@router.delete("/active-monitors/game/{game_id}")
def cancel_game(game_id: str, user_token: str = ""):
    cancelled = cancel_game_alarm(game_id)
    # Also deactivate any matching DB alarm so the poller doesn't re-fire it
    if db.engine is not None and user_token:
        try:
            with Session(db.engine) as session:
                session.query(Alarm).filter(
                    Alarm.user_token == user_token,
                    Alarm.target_id  == game_id,
                    Alarm.condition_type == "score_diff",
                    Alarm.is_active.is_(True),
                ).update({"is_active": False})
                session.commit()
        except Exception as exc:
            log.error("cancel_game DB deactivation failed: %s", exc)
    return {"cancelled": cancelled, "game_id": game_id}


@router.delete("/active-monitors/player/{player_id}")
def cancel_player(player_id: str, user_token: str = ""):
    cancelled = cancel_player_alarm(player_id)
    # Also deactivate any matching DB alarm so the poller doesn't re-fire it
    if db.engine is not None and user_token:
        try:
            with Session(db.engine) as session:
                session.query(Alarm).filter(
                    Alarm.user_token == user_token,
                    Alarm.target_id  == player_id,
                    Alarm.condition_type.in_(["points", "triple_double"]),
                    Alarm.is_active.is_(True),
                ).update({"is_active": False}, synchronize_session=False)
                session.commit()
        except Exception as exc:
            log.error("cancel_player DB deactivation failed: %s", exc)
    return {"cancelled": cancelled, "player_id": player_id}


@router.delete("/active-monitors/db/{alarm_id}")
def cancel_db_alarm(alarm_id: int, user_token: str = ""):
    """Permanently delete a PostgreSQL alarm after verifying ownership."""
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")
    if not user_token:
        raise HTTPException(status_code=400, detail="user_token is required.")
    with Session(db.engine) as session:
        alarm = session.get(Alarm, alarm_id)
        if alarm is None:
            raise HTTPException(status_code=404, detail="Alarm not found.")
        if alarm.user_token != user_token:
            raise HTTPException(status_code=403, detail="Not your alarm.")
        target_id      = alarm.target_id
        condition_type = alarm.condition_type
        session.delete(alarm)
        session.commit()
    # Also stop any in-memory monitoring thread for this target so it doesn't
    # keep logging after the DB row is gone.
    if condition_type == "score_diff":
        cancel_game_alarm(target_id)
    else:
        cancel_player_alarm(target_id)
    return {"deleted": True, "alarm_id": alarm_id}


@router.get("/trophy-room")
def trophy_room(user_token: str = ""):
    """Get notification history for a user (Trophy Room)."""
    if not user_token or db.engine is None:
        return {"notifications": []}
    try:
        with Session(db.engine) as session:
            rows = session.query(NotificationHistoryDB).filter_by(
                user_token=user_token
            ).order_by(NotificationHistoryDB.sent_at.desc()).limit(50).all()
            return {"notifications": [
                {
                    "title": r.title,
                    "body": r.body,
                    "sent_at": r.sent_at.isoformat() if r.sent_at else "",
                }
                for r in rows
            ]}
    except Exception as exc:
        log.error("trophy-room error: %s", exc)
        return {"notifications": []}
