"""Basketball one-shot alarms: the async poller.

Every cycle it reads the active alarms from the DB, checks each one against
its game (score gap or player stats) and fires the ones whose condition is
met. It runs as an asyncio task started by main's lifespan; a new alarm wakes
it at once (_wake_alarm_poller).
"""
import asyncio
import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy.orm import Session

import db
from db import Alarm
from i18n import t_body_game, t_body_period_start, t_title
from monitor import (
    _clock_minutes_remaining,
    _fire_once,
    _send_push_notification,
    close_game_key,
    early_points_key,
    get_games_by_id,
    period_start_key,
    total_points_key,
    triple_double_key,
)
from score365_adapter import fetch_player_boxscore as api_fetch_boxscore, next_game_start
from store import _get_user_language_from_db


log = logging.getLogger("nba_monitor")


def _get_event_state(event: dict) -> str:
    """Return game status state: 'pre' | 'in' | 'post'."""
    try:
        return event.get("status", {}).get("type", {}).get("state", "pre")
    except Exception:
        return "pre"


def _get_event_period(event: dict) -> int:
    """Return current period (quarter) of the event, or 0 if not started."""
    try:
        return int(event.get("status", {}).get("period", 0))
    except Exception:
        return 0


def _extract_game_diff(event: dict) -> int | None:
    """Return absolute score difference for a live/finished event, or None."""
    try:
        comps = event["competitions"][0]["competitors"]
        scores = [int(c["score"]) for c in comps]
        return abs(scores[0] - scores[1])
    except Exception:
        return None


def _extract_player_pts(event: dict, target_id: str) -> int | None:
    """Return the current point total for target_id player, or None if not found."""
    try:
        leaders = event.get("competitions", [{}])[0].get("leaders", [])
        for cat in leaders:
            if cat.get("abbreviation") != "PTS":
                continue
            for leader in cat.get("leaders", []):
                if str(leader.get("athlete", {}).get("id")) == str(target_id):
                    return int(float(leader.get("value", 0)))
    except Exception as exc:
        log.debug("poller: no points leader for player in event: %s", exc)
    return None


def _extract_player_stats(event: dict, target_id: str) -> dict[str, int]:
    """
    Return a dict of stat totals (PTS, REB, AST, STL, BLK) for target_id
    using the scoreboard leaders block. Returns empty dict if player not found.
    """
    stats: dict[str, int] = {}
    try:
        leaders = event.get("competitions", [{}])[0].get("leaders", [])
        for cat in leaders:
            abbr = cat.get("abbreviation", "")
            if abbr not in ("PTS", "REB", "AST", "STL", "BLK"):
                continue
            for leader in cat.get("leaders", []):
                if str(leader.get("athlete", {}).get("id")) == str(target_id):
                    stats[abbr] = int(float(leader.get("value", 0)))
    except Exception as exc:
        log.debug("poller: player stat leaders unreadable: %s", exc)
    return stats


_summary_cache: dict[str, dict] = {}   # game_id → boxscore JSON (shared across poller ticks)


def _fetch_game_summary(game_id: str) -> dict | None:
    """Fetch (and cache) the boxscore for a specific game via 365scores."""
    if game_id in _summary_cache:
        return _summary_cache[game_id]
    try:
        data = api_fetch_boxscore(game_id)
        if data:
            _summary_cache[game_id] = data
        return data
    except Exception as exc:
        log.warning("_fetch_game_summary failed for %s: %s", game_id, exc)
        return None


def _player_pts_from_summary(summary: dict, player_id: str) -> int | None:
    """Extract current points for a player from the boxscore summary."""
    try:
        for section in summary.get("boxscore", {}).get("players", []):
            for stats_group in section.get("statistics", []):
                names = stats_group.get("names", [])
                for entry in stats_group.get("athletes", []):
                    if str(entry.get("athlete", {}).get("id")) == str(player_id):
                        raw = dict(zip(names, entry.get("stats", []), strict=False))
                        return int(raw.get("PTS", 0) or 0)
    except Exception as exc:
        log.debug("poller: player points unreadable from box score: %s", exc)
    return None


def _player_stats_from_summary(summary: dict, player_id: str) -> dict[str, int]:
    """Extract PTS/REB/AST/STL/BLK for a player from the boxscore summary."""
    try:
        for section in summary.get("boxscore", {}).get("players", []):
            for stats_group in section.get("statistics", []):
                names = stats_group.get("names", [])
                for entry in stats_group.get("athletes", []):
                    if str(entry.get("athlete", {}).get("id")) == str(player_id):
                        raw = dict(zip(names, entry.get("stats", []), strict=False))
                        return {k: int(raw.get(k, 0) or 0) for k in ("PTS", "REB", "AST", "STL", "BLK")}
    except Exception as exc:
        log.debug("poller: player stats unreadable from box score: %s", exc)
    return {}


def _period_str(period: int) -> str:
    return f"Q{period}" if period <= 4 else f"OT{period - 4}"


def _check_and_fire(alarm: Alarm, events: list[dict], summary: dict | None = None, language: str = "en") -> dict | None | bool:
    """
    Return a dict {"title": ..., "body": ...} if the alarm condition is met.
    Return None if the alarm has expired and should be deactivated without firing.
    Return False if condition not yet met (keep watching).
    """
    game_name   = alarm.game_name   or alarm.target_name or alarm.target_id
    player_name = alarm.target_name or alarm.target_id

    if alarm.condition_type == "score_diff":
        required_quarter = alarm.start_quarter or 4
        for event in events:
            if str(event.get("id")) != str(alarm.target_id):
                continue
            state  = _get_event_state(event)
            period = _get_event_period(event)
            if state == "post":
                return None
            if state != "in":
                continue

            # "Notify at start" — fire when the selected quarter begins
            if getattr(alarm, 'notify_at_start', False):
                quarter_started = False
                if required_quarter == 5:
                    quarter_started = period > 4 or (period == 4 and _clock_minutes_remaining(event) <= 5.0)
                else:
                    quarter_started = period >= required_quarter
                if quarter_started:
                    diff = _extract_game_diff(event) or 0
                    return {
                        "title": t_title("period_starting", language),
                        "body":  t_body_period_start(game_name, period, diff, language),
                    }

            if required_quarter == 5:
                last5 = period > 4 or (period == 4 and _clock_minutes_remaining(event) <= 5.0)
                if not last5:
                    continue
            elif period < required_quarter:
                continue
            diff = _extract_game_diff(event)
            if diff is not None and diff <= alarm.threshold:
                return {
                    "title": t_title("smart_alarm", language),
                    "body":  t_body_game(game_name, period, diff, language),
                }

    elif alarm.condition_type == "points":
        quarter_limit = alarm.start_quarter or 0
        log.info("POLLER DEBUG: checking pts alarm | player=%s id=%s thr=%s game_id=%s summary=%s",
                 player_name, alarm.target_id, alarm.threshold, alarm.game_id, "YES" if summary else "NO")
        for event in events:
            if alarm.game_id and str(event.get("id")) != str(alarm.game_id):
                continue  # only check the specific game this alarm was set for
            state  = _get_event_state(event)
            period = _get_event_period(event)
            if quarter_limit > 0 and period > quarter_limit:
                return None
            # Use full boxscore if available; fall back to leaders block
            pts = (_player_pts_from_summary(summary, alarm.target_id)
                   if summary else None)
            if pts is None:
                pts = _extract_player_pts(event, alarm.target_id)
            log.info("POLLER DEBUG: player=%s pts=%s state=%s period=%s thr=%s",
                     player_name, pts, state, period, alarm.threshold)
            if state == "post" and (pts is None or pts < alarm.threshold):
                return None
            if pts is not None and pts >= alarm.threshold:
                if quarter_limit > 0:
                    return {
                        "title": "Player Alert!",
                        "body":  f"{player_name} already has {pts} pts in {_period_str(period)} — on fire early!",
                    }
                return {
                    "title": "Player Alert!",
                    "body":  f"{player_name} has scored {pts} points in {game_name}!",
                }

    elif alarm.condition_type == "triple_double":
        for event in events:
            if alarm.game_id and str(event.get("id")) != str(alarm.game_id):
                continue  # only check the specific game this alarm was set for
            stats = (_player_stats_from_summary(summary, alarm.target_id)
                     if summary else {})
            if not stats:
                stats = _extract_player_stats(event, alarm.target_id)
            if stats:
                near_double = sum(1 for v in stats.values() if v >= 8)
                if near_double >= 3:
                    hot = [f"{k} {v}" for k, v in stats.items() if v >= 8]
                    return {
                        "title": "Triple-Double Watch!",
                        "body":  f"{player_name}: {' / '.join(hot)} in {game_name}!",
                    }

    return False


# Longer than any real game, overtimes included.
_GAME_MAX_DURATION = timedelta(hours=5)


def _started_long_ago(event: dict) -> bool:
    """True if the game tipped off too long ago for an alert to still be useful."""
    try:
        start = datetime.fromisoformat(event.get("date", ""))
    except (TypeError, ValueError):
        return False
    if start.tzinfo is None:
        start = start.replace(tzinfo=UTC)
    return datetime.now(UTC) - start > _GAME_MAX_DURATION


# A new alarm wakes the poller. With no alarm to watch, the poller sleeps until
# shortly before the next scheduled game (up to an hour), so an alarm set during
# a live game used to wait out that sleep and could miss the game entirely.
# Both are set when the poller starts, on its own event loop.
_poller_wake: asyncio.Event | None = None
_poller_loop: asyncio.AbstractEventLoop | None = None


def _wake_alarm_poller() -> None:
    """Run the alarm poller's next cycle now. Safe from any thread."""
    loop, wake = _poller_loop, _poller_wake
    if loop is None or wake is None or loop.is_closed():
        return
    loop.call_soon_threadsafe(wake.set)


async def _poller_sleep(seconds: float) -> None:
    """Sleep up to `seconds`, ending early when an alarm is created."""
    wake = _poller_wake
    if wake is None:
        await asyncio.sleep(seconds)
        return
    try:
        await asyncio.wait_for(wake.wait(), timeout=seconds)
    except TimeoutError:
        pass
    wake.clear()


async def _alarm_poller() -> None:
    """
    Per cycle:
      1. Load all is_active alarms from DB.
      2. Fetch each league's games once and match every alarm by game id.
      3. Run _check_and_fire for alarms whose game has started.
      4. Expire an alarm when its game is final, or once its game_date is more
         than a day in the past (backstop for a game we never saw).

    Alarms are matched by game id, never by date: clients send game_date as
    their own calendar day (Eastern, UTC or local), so the same game can carry
    different dates, and a late game crosses Eastern midnight while still live.

    Poll interval: 60 s while any alarm is being watched, otherwise until
    shortly before the next scheduled game. Creating an alarm cuts either
    sleep short (_wake_alarm_poller).
    """
    global _poller_loop, _poller_wake
    _poller_loop = asyncio.get_running_loop()
    _poller_wake = asyncio.Event()
    while True:
        if db.engine is None:
            await asyncio.sleep(60)
            continue
        alarms: list = []
        alarms_by_league: dict[str, list[Alarm]] = {}
        try:
            with Session(db.engine) as session:
                alarms = (
                    session.query(Alarm)
                           .filter(Alarm.is_active.is_(True))
                           .all()
                )

            now_eastern = datetime.now(UTC) - timedelta(hours=5)
            yesterday_str = (now_eastern - timedelta(days=1)).strftime("%Y%m%d")
            tomorrow_str  = (now_eastern + timedelta(days=1)).strftime("%Y%m%d")

            # ── Group alarms by league so each feed is fetched once ──
            stale: list[Alarm] = []
            for alarm in alarms:
                # Alarms with no game_date are pre-migration orphans — expire them all.
                if not alarm.game_date:
                    stale.append(alarm)
                    continue
                # Backstop for alarms whose game never showed up in the feed.
                # Without this, the user's "active alarms" list grows forever.
                if alarm.game_date < yesterday_str:
                    stale.append(alarm)
                    continue
                # More than a day ahead — can't be live yet. "Tomorrow" must be
                # checked: a client east of New York dates tonight's game tomorrow.
                if alarm.game_date > tomorrow_str:
                    continue
                alarms_by_league.setdefault(alarm.league or "nba", []).append(alarm)

            # Drop the stale ones first so we never check them
            if stale:
                with Session(db.engine) as session:
                    for a in stale:
                        row = session.get(Alarm, a.id)
                        if row:
                            row.is_active = False
                    session.commit()
                for a in stale:
                    log.info("ALARM EXPIRED   | alarm_id=%d | %s | game_date=%s past | ...%s",
                             a.id, a.target_name or a.target_id, a.game_date, a.user_token[-8:])

            # ── Fetch each league once and pair every alarm with its game ──
            started: list[tuple[Alarm, dict]] = []
            for league, league_alarms in alarms_by_league.items():
                try:
                    games = await asyncio.to_thread(get_games_by_id, league)
                except Exception as exc:
                    log.warning("Poller: %s games fetch failed: %s", league, exc)
                    continue
                for alarm in league_alarms:
                    event = games.get(str(alarm.game_id or alarm.target_id))
                    # Not in the feed = unknown (e.g. one endpoint failed), so keep
                    # the alarm. Only the game's own status may end it.
                    if event is not None and _get_event_state(event) != "pre":
                        started.append((alarm, event))

            # Pre-fetch boxscore summaries for player alarms (still 365-based)
            _summary_cache.clear()
            player_game_ids = {
                alarm.game_id for alarm, _ in started
                if alarm.condition_type in ("points", "triple_double") and alarm.game_id
            }
            summaries: dict[str, dict | None] = {}
            for gid in player_game_ids:
                summaries[gid] = await asyncio.to_thread(_fetch_game_summary, gid)

            for alarm, event in started:
                try:
                    summary = summaries.get(alarm.game_id) if alarm.game_id else None
                    alarm_lang = _get_user_language_from_db(alarm.user_token)

                    result = _check_and_fire(alarm, [event], summary, language=alarm_lang)
                    if _get_event_state(event) == "post" and (
                        result is False or _started_long_ago(event)
                    ):
                        result = None   # game over: expire, never ring hours late
                    if isinstance(result, dict):
                        # The radar builds its keys with the same functions, so
                        # a manual alarm and a favorite asking for the same
                        # thing ring once (see monitor.close_game_key).
                        gid = alarm.game_id or alarm.target_id
                        pid = alarm.target_id
                        if alarm.condition_type == "score_diff" and getattr(alarm, "notify_at_start", False):
                            dedup_key = period_start_key(gid, alarm.start_quarter or 4)
                        elif alarm.condition_type == "score_diff":
                            dedup_key = close_game_key(gid, alarm.start_quarter or 4, alarm.threshold)
                        elif alarm.condition_type == "points" and (alarm.start_quarter or 0) > 0:
                            dedup_key = early_points_key(gid, pid, alarm.start_quarter, alarm.threshold)
                        elif alarm.condition_type == "points":
                            dedup_key = total_points_key(gid, pid, alarm.threshold)
                        else:  # triple_double
                            dedup_key = triple_double_key(gid, pid)

                        if not _fire_once(dedup_key, alarm.user_token):
                            # Already fired by radar or a previous poller tick — skip
                            with Session(db.engine) as session:
                                db_row = session.get(Alarm, alarm.id)
                                if db_row:
                                    db_row.is_active = False
                                    session.commit()
                            continue

                        log.info(
                            "POLLER ALARM fire   | alarm_id=%d | %s | %s",
                            alarm.id,
                            alarm.target_name or alarm.target_id,
                            alarm.user_token[-8:],
                        )
                        _send_push_notification(
                            push_token=alarm.user_token,
                            title=result["title"],
                            body=result["body"],
                            sound_channel="classic_alarm",
                            alert_type=alarm.alert_type or "alarm",
                        )
                        with Session(db.engine) as session:
                            db_row = session.get(Alarm, alarm.id)
                            if db_row:
                                db_row.is_active = False
                                session.commit()
                    elif result is None:
                        log.info("ALARM EXPIRED   | alarm_id=%d | %s | condition never met | ...%s",
                                 alarm.id, alarm.target_name or alarm.target_id, alarm.user_token[-8:])
                        with Session(db.engine) as session:
                            db_row = session.get(Alarm, alarm.id)
                            if db_row:
                                db_row.is_active = False
                                session.commit()
                except Exception as alarm_err:
                    log.error("Poller error alarm %d: %s", alarm.id, alarm_err)

            # NOTE: Favorite players and teams are monitored exclusively by the
            # background radar (monitor.py _run_radar_tick) which has its own
            # per-day fire-once deduplication.  Checking them here too caused
            # double notifications (separate dedup sets).  Do not re-add.

        except Exception as exc:
            log.error("Poller: cycle error – %s", exc)

        # Dynamic sleep: back off when there is no alarm to watch.
        # Otherwise sleep until 2 min before the next scheduled game (across all
        # leagues the active alarms care about).
        if alarms_by_league:
            await _poller_sleep(60)
        else:
            alarm_leagues = list({alarm.league or "nba" for alarm in alarms}) if alarms else None
            nxt = await asyncio.to_thread(next_game_start, alarm_leagues)
            if nxt is not None:
                secs = (nxt - datetime.now(UTC)).total_seconds() - 120
                secs = max(60.0, min(secs, 3600.0))  # clamp: 1 min – 1 hour
                log.info("Poller: next game at %s — sleeping %.0f s", nxt.isoformat(), secs)
                await _poller_sleep(secs)
            else:
                await _poller_sleep(6 * 3600)  # no upcoming games in feed → 6 h (off-season / schedule not yet published)
