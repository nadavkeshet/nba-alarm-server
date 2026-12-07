"""Create basketball one-shot alarms: game score gap and player stats."""
import logging

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy import or_
from sqlalchemy.orm import Session

import db
from db import Alarm
from alarm_poller import _wake_alarm_poller
from basketball_leagues import _league_for_alarm, _resolve_monitor_game_id
from monitor import _eastern_today, _ensure_radar_running


log = logging.getLogger("nba_monitor")
router = APIRouter()


# ── DB Alarm Endpoint ──────────────────────────────────────────────────────────

class SetAlarmRequest(BaseModel):
    user_token:      str
    target_id:       str
    target_name:     str = ""
    condition_type:  str
    threshold:       int
    start_quarter:   int = 4
    game_id:         str = ""
    game_name:       str = ""
    alert_type:      str = "alarm"
    notify_at_start: bool = False


@router.post("/set_alarm")
def set_alarm(req: SetAlarmRequest):
    """Persist a new alarm to PostgreSQL."""
    if not req.user_token or not req.user_token.strip():
        raise HTTPException(status_code=400, detail="user_token is required.")
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")
    condition_type = req.condition_type.strip().lower()
    if condition_type not in ("points", "score_diff", "triple_double"):
        raise HTTPException(
            status_code=400,
            detail="condition_type must be 'points', 'score_diff', or 'triple_double'.",
        )
    with Session(db.engine) as session:
        # Remove any existing active alarm for this user + target + condition slot.
        # For "points", pts_goal (start_quarter=0) and pts_early (start_quarter>0)
        # are independent — match on whether start_quarter is zero/nonzero to allow
        # both to exist simultaneously while still overriding the same sub-type.
        q = session.query(Alarm).filter(
            Alarm.user_token     == req.user_token,
            Alarm.target_id      == req.target_id,
            Alarm.condition_type == condition_type,
            Alarm.is_active.is_(True),
        )
        if condition_type == "points":
            if req.start_quarter and req.start_quarter > 0:
                # pts_early: only replace other pts_early rows (quarter-limited)
                q = q.filter(Alarm.start_quarter > 0)
            else:
                # pts_goal: only replace other pts_goal rows (no quarter limit)
                q = q.filter((Alarm.start_quarter == 0) | Alarm.start_quarter.is_(None))
        q.delete()
        alarm = Alarm(
            user_token=req.user_token,
            target_id=req.target_id,
            target_name=req.target_name or req.target_id,
            condition_type=condition_type,
            threshold=req.threshold,
            start_quarter=req.start_quarter,
            game_id=req.game_id or req.target_id,
            game_name=req.game_name or req.target_name or req.target_id,
            alert_type=req.alert_type or "alarm",
            notify_at_start=req.notify_at_start,
            is_active=True,
        )
        session.add(alarm)
        session.commit()
        session.refresh(alarm)
        alarm_id = alarm.id
    _wake_alarm_poller()
    return {
        "status":         "alarm_set",
        "alarm_id":       alarm_id,
        "target_id":      req.target_id,
        "condition_type": req.condition_type,
        "threshold":      req.threshold,
    }


# ── Game Alarm ─────────────────────────────────────────────────────────────────

class AlarmRequest(BaseModel):
    game_id: str
    game_name: str
    max_diff: int
    start_quarter: int
    push_token: str
    sound_channel: str      = "classic_alarm"
    alert_type: str         = "alarm"
    home_team_id: str       = ""
    away_team_id: str       = ""
    league: str | None   = None    # explicit from iOS; falls back to lookup
    notify_at_start: bool   = False
    game_date: str | None = None   # "YYYYMMDD" for future-day alarms


@router.post("/start-alarm")
async def start_alarm(req: AlarmRequest):
    """Register game alarm in DB; _alarm_poller handles the monitoring."""
    if not req.push_token or not req.push_token.strip():
        raise HTTPException(status_code=400, detail="push_token is required.")

    # Resolve the league for this alarm. The poller needs it so it can fetch
    # games from the right competition — get_today_games() is NBA-only.
    league = _league_for_alarm(req.home_team_id or None, req.away_team_id or None, req.league)
    # Default game_date to "today" (Eastern). Without this, the poller can
    # never expire stale alarms whose game has already finished on a prior day.
    game_date = req.game_date or _eastern_today()

    # Translate bsd-* / s365-* canonical IDs to the bare 365scores numeric ID
    # that the alarm poller and boxscore fetcher expect.  The /games endpoint
    # now routes through basketball_source (returns prefixed IDs), while the
    # poller still fetches from score365_adapter (bare IDs).  Resolving here
    # keeps the poller, dedup logic, and boxscore path unchanged.
    monitor_game_id = _resolve_monitor_game_id(req.game_id, req.game_name, league, game_date)

    if db.engine is not None:
        try:
            with Session(db.engine) as session:
                # Dedup: replace any existing active alarm for same user+game.
                # Match on both the original (possibly prefixed) and the resolved
                # ID so re-setting an alarm always cancels the previous one even
                # if it was stored under a different ID format.
                session.query(Alarm).filter(
                    Alarm.user_token     == req.push_token,
                    Alarm.condition_type == "score_diff",
                    Alarm.is_active.is_(True),
                    or_(
                        Alarm.target_id == req.game_id,
                        Alarm.target_id == monitor_game_id,
                    ),
                ).update({"is_active": False}, synchronize_session=False)
                session.add(Alarm(
                    user_token       = req.push_token,
                    target_id        = monitor_game_id,
                    target_name      = req.game_name,
                    condition_type   = "score_diff",
                    threshold        = req.max_diff,
                    start_quarter    = req.start_quarter,
                    game_id          = monitor_game_id,
                    game_name        = req.game_name,
                    home_team_id     = req.home_team_id or None,
                    away_team_id     = req.away_team_id or None,
                    league           = league,
                    alert_type       = req.alert_type,
                    notify_at_start  = req.notify_at_start,
                    game_date        = game_date,
                ))
                session.commit()
        except Exception as exc:
            log.error("start_alarm DB write failed: %s", exc)
    log.info("ALARM REGISTERED | game=%s | diff<=%d Q%d+ | monitor_id=%s | ...%s",
             req.game_name, req.max_diff, req.start_quarter, monitor_game_id, req.push_token[-8:])
    _wake_alarm_poller()
    _ensure_radar_running()
    return {
        "status":        "monitoring_started",
        "game":          req.game_name,
        "max_diff":      req.max_diff,
        "start_quarter": req.start_quarter,
    }


# ── Player Alarm ───────────────────────────────────────────────────────────────

class PlayerAlarmRequest(BaseModel):
    game_id: str
    game_name: str
    player_id: str
    player_name: str
    push_token: str
    sound_channel: str    = "classic_alarm"
    condition: str        = "pts_goal"
    pts_threshold: int    = 20
    quarter_deadline: int = 3
    alert_type: str       = "alarm"
    home_team_id: str     = ""
    away_team_id: str     = ""
    league: str | None = None
    game_date: str | None = None   # "YYYYMMDD" for future-day alarms


@router.post("/start-player-alarm")
async def start_player_alarm(req: PlayerAlarmRequest):
    """Register player alarm in DB; _alarm_poller handles the monitoring."""
    if not req.push_token or not req.push_token.strip():
        raise HTTPException(status_code=400, detail="push_token is required.")

    league = _league_for_alarm(req.home_team_id or None, req.away_team_id or None, req.league)
    game_date = req.game_date or _eastern_today()

    # Resolve the game_id to a bare 365scores ID so the poller can find the
    # game in the 365scores scoreboard and fetch the correct boxscore for
    # player-stat lookups.  target_id stays as the player ID (365scores).
    monitor_game_id = _resolve_monitor_game_id(req.game_id, req.game_name, league, game_date)

    if db.engine is not None:
        try:
            if req.condition == "triple_double":
                condition_type = "triple_double"
                start_q = None
            elif req.condition == "pts_early":
                condition_type = "points"
                start_q = req.quarter_deadline
            else:  # pts_goal
                condition_type = "points"
                start_q = None
            with Session(db.engine) as session:
                # Dedup: replace any existing active alarm for same user+player+condition
                q = session.query(Alarm).filter(
                    Alarm.user_token     == req.push_token,
                    Alarm.target_id      == req.player_id,
                    Alarm.condition_type == condition_type,
                    Alarm.is_active.is_(True),
                )
                if start_q is None:
                    # pts_goal: dedup rows stored with either NULL or 0 (legacy /set_alarm used 0)
                    q = q.filter(or_(Alarm.start_quarter.is_(None), Alarm.start_quarter == 0))
                else:
                    q = q.filter(Alarm.start_quarter == start_q)
                q.update({"is_active": False}, synchronize_session=False)
                session.add(Alarm(
                    user_token     = req.push_token,
                    target_id      = req.player_id,
                    target_name    = req.player_name,
                    condition_type = condition_type,
                    threshold      = req.pts_threshold,
                    start_quarter  = start_q,
                    game_id        = monitor_game_id,
                    game_name      = req.game_name,
                    league         = league,
                    alert_type     = req.alert_type,
                    game_date      = game_date,
                ))
                session.commit()
        except Exception as exc:
            log.error("start_player_alarm DB write failed: %s", exc)
    log.info("ALARM REGISTERED | player=%s | %s threshold=%d | ...%s",
             req.player_name, req.condition, req.pts_threshold, req.push_token[-8:])
    _wake_alarm_poller()
    _ensure_radar_running()
    return {
        "status":    "player_monitoring_started",
        "game":      req.game_name,
        "player":    req.player_name,
        "condition": req.condition,
    }
