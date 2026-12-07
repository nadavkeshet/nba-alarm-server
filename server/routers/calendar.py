"""Calendar subscriptions: webcal/ICS feeds of a user's matches."""
import time
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

import db
from db import CalendarSubscriptionDB, _mint_calendar_token
from routers.common import require_token
from store import _get_user_language_from_db


router = APIRouter()


# ─── Calendar subscriptions (webcal/ICS) ────────────────────────────────────

_CAL_HOST = "clutchalarm.com"
_ICS_CACHE: dict[str, tuple[float, str]] = {}   # token -> (expiry_monotonic, ics_text)
_ICS_TTL = 300.0

_CAL_SCOPES = {"favorites", "custom", "all", "world_cup"}
_CAL_NAMES = {
    "favorites": "Clutch Alarm – Favorites",
    "custom":    "Clutch Alarm – Custom",
    "all":       "Clutch Alarm – All Matches",
    "world_cup": "Clutch Alarm – World Championship",
}


class CalendarSubscribeRequest(BaseModel):
    user_token: str
    scope: str
    include_players: bool = False
    custom_soccer_teams: list[dict] = []        # [{"ids":[..], "leagues":[..]}] (old {"id","league"} ok)
    custom_soccer_team_ids: list[str] = []      # legacy (no league), kept for back-compat
    custom_soccer_league_slugs: list[str] = []
    custom_bball_teams: list[dict] = []         # [{"ids":[..], "leagues":[..]}] (old {"id","league"} ok)
    custom_bball_league_slugs: list[str] = []


class CalendarRevokeRequest(BaseModel):
    user_token: str
    token: str


@router.post("/calendar/subscribe")
def calendar_subscribe(req: CalendarSubscribeRequest):
    require_token(req.user_token)
    if req.scope not in _CAL_SCOPES:
        raise HTTPException(status_code=400, detail="invalid scope")
    params = {
        "include_players": req.include_players,
        "custom_soccer_teams": req.custom_soccer_teams,
        "custom_soccer_team_ids": req.custom_soccer_team_ids,
        "custom_soccer_league_slugs": req.custom_soccer_league_slugs,
        "custom_bball_teams": req.custom_bball_teams,
        "custom_bball_league_slugs": req.custom_bball_league_slugs,
    }
    with Session(db.engine) as session:
        # Reuse an existing non-revoked subscription for (user, scope); for custom,
        # also require identical params so different custom sets get distinct tokens.
        q = session.query(CalendarSubscriptionDB).filter_by(
            user_token=req.user_token, scope=req.scope, revoked=False)
        existing = None
        for row in q.all():
            if req.scope != "custom" or (row.params or {}) == params:
                existing = row
                break
        if existing is not None:
            existing.params = params
            existing.updated_at = datetime.now(UTC)
            token = existing.token
        else:
            token = _mint_calendar_token()
            session.add(CalendarSubscriptionDB(
                token=token, user_token=req.user_token, scope=req.scope, params=params))
        session.commit()
    _ICS_CACHE.pop(token, None)   # bust cache on (re)subscribe
    return {
        "token": token,
        "webcal_url": f"webcal://{_CAL_HOST}/cal/{token}.ics",
        "https_url": f"https://{_CAL_HOST}/cal/{token}.ics",
    }


@router.get("/calendar/{token}.ics")
def calendar_ics_feed(token: str):
    import calendar_scope
    import calendar_ics
    cached = _ICS_CACHE.get(token)
    if cached and cached[0] > time.monotonic():
        return Response(content=cached[1], media_type="text/calendar; charset=utf-8",
                        headers={"Cache-Control": "public, max-age=300"})
    with Session(db.engine) as session:
        row = session.get(CalendarSubscriptionDB, token)
        if row is None or row.revoked:
            raise HTTPException(status_code=404, detail="calendar not found")
        scope, params, user_token = row.scope, (row.params or {}), row.user_token
        matches = calendar_scope.collect_matches(session, scope, params, user_token)
    lang = _get_user_language_from_db(user_token) or "en"
    ics = calendar_ics.build_calendar(matches, cal_name=_CAL_NAMES.get(scope, "Clutch Alarm"), lang=lang)
    _ICS_CACHE[token] = (time.monotonic() + _ICS_TTL, ics)
    return Response(content=ics, media_type="text/calendar; charset=utf-8",
                    headers={"Cache-Control": "public, max-age=300"})


@router.post("/calendar/revoke")
def calendar_revoke(req: CalendarRevokeRequest):
    require_token(req.user_token)
    with Session(db.engine) as session:
        row = session.get(CalendarSubscriptionDB, req.token)
        if row is None or row.user_token != req.user_token:
            raise HTTPException(status_code=404, detail="subscription not found")
        row.revoked = True
        session.commit()
    _ICS_CACHE.pop(req.token, None)
    return {"status": "revoked", "token": req.token}


@router.get("/calendar/subscriptions")
def calendar_subscriptions(user_token: str = ""):
    require_token(user_token)
    with Session(db.engine) as session:
        rows = session.query(CalendarSubscriptionDB).filter_by(
            user_token=user_token, revoked=False).order_by(
            CalendarSubscriptionDB.created_at.desc()).all()
        out = [{
            "token": r.token, "scope": r.scope, "params": r.params or {},
            "webcal_url": f"webcal://{_CAL_HOST}/cal/{r.token}.ics",
            "https_url": f"https://{_CAL_HOST}/cal/{r.token}.ics",
            "created_at": r.created_at.isoformat() if r.created_at else None,
        } for r in rows]
    return {"subscriptions": out}
