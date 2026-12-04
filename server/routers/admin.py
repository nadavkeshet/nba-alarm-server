"""Admin: broadcast push to all users. Guarded by the ADMIN_KEY header."""
import logging
import os
import secrets

from fastapi import APIRouter, HTTPException, Header
from pydantic import BaseModel
from sqlalchemy.orm import Session

import db
from db import Alarm, FavoritePlayerDB, FavoriteTeamDB, UserPreferenceDB
from monitor import _send_push_notification


log = logging.getLogger("nba_monitor")
router = APIRouter()


# ── Admin: Broadcast push to all users ────────────────────────────────────────

ADMIN_KEY = os.environ.get("ADMIN_KEY", "")

class BroadcastRequest(BaseModel):
    title: str
    body:  str
    alert_type: str = "info"   # "alarm" plays sound, "info" is silent

@router.post("/admin/broadcast")
def admin_broadcast(req: BroadcastRequest, x_admin_key: str = Header(default="")):
    # Fail closed: an unset ADMIN_KEY must not let an empty header through.
    if not ADMIN_KEY or not secrets.compare_digest(x_admin_key, ADMIN_KEY):
        raise HTTPException(status_code=403, detail="Forbidden")
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")

    with Session(db.engine) as session:
        tokens: set[str] = set()
        tokens.update(r[0] for r in session.query(Alarm.user_token).distinct())
        tokens.update(r[0] for r in session.query(FavoritePlayerDB.user_token).distinct())
        tokens.update(r[0] for r in session.query(FavoriteTeamDB.user_token).distinct())
        tokens.update(r[0] for r in session.query(UserPreferenceDB.user_token).distinct())
        tokens.discard("")
        tokens.discard(None)

    sent = 0
    failed = 0
    for token in tokens:
        try:
            _send_push_notification(
                push_token=token,
                title=req.title,
                body=req.body,
                alert_type=req.alert_type,
                sound_channel="classic_alarm" if req.alert_type == "alarm" else "silent",
            )
            sent += 1
        except Exception as exc:
            log.warning("Broadcast: failed for %s: %s", token[-8:], exc)
            failed += 1

    log.info("Broadcast complete: sent=%d failed=%d", sent, failed)
    return {"sent": sent, "failed": failed, "total_tokens": len(tokens)}
