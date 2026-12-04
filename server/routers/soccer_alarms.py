"""Soccer one-shot alarms: create, list and cancel."""
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

import db
import team_names_he
from db import SoccerAlarmDB


router = APIRouter()


# ── Soccer alarm CRUD ────────────────────────────────────────────────────────

# alarm_type values accepted by the API. Keep in sync with the iOS SoccerAlarmType
# enum and the soccer_monitor evaluator.
_SOCCER_ALARM_TYPES = {
    "match",          # single-match alarm — config carries the condition
    "late_drama",     # any tracked match, ≥75', score within 1
    "knockout_et",    # any tracked knockout match entering ET or pens
    "comeback",       # favorite team trailing, score brought within 1
    "hat_trick",      # legacy — superseded by player_alert with hat_trick_watch=True
    "red_card",       # red card in close match in last 20 min
    "big_chance",     # 3+ big chances in last 10 min, score within 1
    "penalty",        # penalty awarded in any tracked match
    "drama_radar",    # Drama Engine threshold
    "player_alert",   # per-player goal/card/hattrick watch (config carries toggles)
    # v3.1 modular types — config carries the sub-options:
    "match_moments",  # config flags kickoff/halftime/extra_time/penalties (multi-fire)
    "card_penalty",   # config flags red_card/penalty (fire on any such event)
    "sensation",      # underdog leading — config stores the underdog (resolved at creation)
    "score_gap",      # threshold=max_diff, config.from_minute=start; fires once when gap<=threshold
}


class SoccerAlarmRequest(BaseModel):
    user_token: str
    alarm_type: str
    match_id: str | None = None       # canonical id ('bsd-372') — required for 'match' type
    match_name: str | None = None     # human-readable "Home vs Away" for display in Active tab
    competition_id: str | None = None # slug — used by radar-style alarms to scope
    player_id: str | None = None      # for hat_trick
    threshold: float | None = None    # interpretation depends on alarm_type
    config: dict | None = None        # alarm-type-specific overrides
    alert_type: str = "alarm"            # 'alarm' | 'silent'


@router.post("/soccer-alarm")
def soccer_alarm_create(req: SoccerAlarmRequest):
    """Create a soccer alarm. Returns the row id for later deletion."""
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")
    if not req.user_token.strip():
        raise HTTPException(status_code=400, detail="user_token is required.")
    if req.alarm_type not in _SOCCER_ALARM_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"alarm_type must be one of: {sorted(_SOCCER_ALARM_TYPES)}",
        )
    if req.alarm_type == "match" and not req.match_id:
        raise HTTPException(status_code=400, detail="match_id is required for alarm_type='match'.")
    if req.alarm_type in ("hat_trick", "player_alert") and not req.player_id:
        raise HTTPException(status_code=400, detail=f"player_id is required for alarm_type='{req.alarm_type}'.")

    # ── v3.1 modular validation / enrichment ────────────────────────────────
    cfg = dict(req.config or {})
    if req.alarm_type == "late_drama":
        # Clamp to sane bounds; empty config reproduces the legacy ≥75'/≤1 behavior.
        cfg["max_diff"] = max(0, min(3, int(cfg.get("max_diff", 1))))
        cfg["last_minutes"] = max(1, min(45, int(cfg.get("last_minutes", 15))))
        req.config = cfg
    elif req.alarm_type == "match_moments":
        if not any(bool(cfg.get(k)) for k in ("kickoff", "halftime", "extra_time", "penalties")):
            raise HTTPException(status_code=422, detail="select at least one moment.")
    elif req.alarm_type == "card_penalty":
        if not (bool(cfg.get("red_card")) or bool(cfg.get("penalty"))):
            raise HTTPException(status_code=422, detail="select red card and/or penalty.")
    elif req.alarm_type == "sensation":
        if not req.match_id:
            raise HTTPException(status_code=400, detail="match_id is required for alarm_type='sensation'.")
        import soccer_source as _ss
        dog = _ss.resolve_underdog(req.match_id)
        if dog is None:
            raise HTTPException(status_code=422, detail="no clear underdog for this match.")
        cfg.update(dog)  # underdog_is_home / team_id / name / win_prob
        req.config = cfg

    with Session(db.engine) as session:
        # Idempotency: if an active alarm already exists for the same (user, type, match, player),
        # update it in place rather than stacking duplicates.
        existing = session.query(SoccerAlarmDB).filter(
            SoccerAlarmDB.user_token == req.user_token,
            SoccerAlarmDB.alarm_type == req.alarm_type,
            SoccerAlarmDB.match_id == req.match_id,
            SoccerAlarmDB.player_id == req.player_id,
            SoccerAlarmDB.is_active.is_(True),
        ).first()
        if existing:
            existing.competition_id = req.competition_id
            existing.threshold      = req.threshold
            existing.config         = req.config or {}
            existing.alert_type     = req.alert_type
            if req.match_name:
                existing.match_name = req.match_name
            session.commit()
            session.refresh(existing)
            alarm_id = existing.id
            created = False
        else:
            alarm = SoccerAlarmDB(
                user_token=req.user_token,
                alarm_type=req.alarm_type,
                match_id=req.match_id,
                match_name=req.match_name,
                competition_id=req.competition_id,
                player_id=req.player_id,
                threshold=req.threshold,
                config=req.config or {},
                alert_type=req.alert_type,
                is_active=True,
            )
            session.add(alarm)
            session.commit()
            session.refresh(alarm)
            alarm_id = alarm.id
            created = True

    return {
        "status": "alarm_set" if created else "alarm_updated",
        "alarm_id": alarm_id,
        "alarm_type": req.alarm_type,
        "match_id": req.match_id,
    }


@router.delete("/soccer-alarm/{alarm_id}")
def soccer_alarm_delete(alarm_id: int, user_token: str = ""):
    """Deactivate a soccer alarm. Requires the same user_token that created it."""
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")
    if not user_token.strip():
        raise HTTPException(status_code=400, detail="user_token is required.")
    with Session(db.engine) as session:
        alarm = session.query(SoccerAlarmDB).filter(
            SoccerAlarmDB.id == alarm_id,
            SoccerAlarmDB.user_token == user_token,
        ).first()
        if alarm is None:
            raise HTTPException(status_code=404, detail="alarm not found.")
        alarm.is_active = False
        session.commit()
    return {"status": "alarm_deactivated", "alarm_id": alarm_id}


def _match_name_he(name: str | None) -> str | None:
    """Best-effort Hebrew for a 'Home vs Away' match label (both sides must
    resolve, else None so the client keeps the English original)."""
    if not name:
        return None
    for sep in (" vs ", " - "):
        if sep in name:
            h, a = name.split(sep, 1)
            hh = team_names_he.hebrew_name(h.strip())
            ah = team_names_he.hebrew_name(a.strip())
            return f"{hh} נגד {ah}" if hh and ah else None
    return None


@router.get("/soccer-alarms")
def soccer_alarms_list(user_token: str = ""):
    """List a user's active soccer alarms."""
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")
    if not user_token.strip():
        raise HTTPException(status_code=400, detail="user_token is required.")
    with Session(db.engine) as session:
        rows = session.query(SoccerAlarmDB).filter(
            SoccerAlarmDB.user_token == user_token,
            SoccerAlarmDB.is_active.is_(True),
        ).order_by(SoccerAlarmDB.created_at.desc()).limit(50).all()
        out = [{
            "id": r.id,
            "alarm_type": r.alarm_type,
            "match_id": r.match_id,
            "match_name": r.match_name,
            "match_name_he": _match_name_he(r.match_name),
            "competition_id": r.competition_id,
            "player_id": r.player_id,
            "threshold": r.threshold,
            "config": r.config or {},
            "alert_type": r.alert_type,
            "is_active": r.is_active,
            "created_at": r.created_at.isoformat() if r.created_at else None,
            "fired_at": r.fired_at.isoformat() if r.fired_at else None,
        } for r in rows]
    return {"alarms": out}
