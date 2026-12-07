"""Health probes and the legacy EPG stubs that shipped apps still call."""
import logging
import os

from fastapi import APIRouter
from sqlalchemy import text

import db

log = logging.getLogger(__name__)


router = APIRouter()


# ── EPG (legacy broadcast guide) — backward-compat stubs ─────────────────────
# The EPG data source was removed in v3, but the basketball "where to watch"
# guide still calls these — in BOTH the live v2.1 App Store build AND the v3
# build (NBAService.getEPGAll → /epg/all, used by FirstRunPrefetcher). Returning
# the empty-but-valid shapes the apps already handle (an empty broadcasts map)
# keeps those clients on a clean 200 — the guide simply shows nothing instead of
# erroring on a 404. Drop these only once no shipped build references /epg.

@router.get("/epg")
def epg_for_game(game_id: str = "", country: str = "il"):
    """Legacy single-game broadcast lookup. EPG is gone — return the empty shape."""
    return {"game_id": game_id, "broadcasts": []}


@router.get("/epg/all")
def epg_all_games(country: str = "il"):
    """Legacy all-games broadcast map. EPG is gone — return the empty shape."""
    return {"broadcasts": {}}


# ── Health ─────────────────────────────────────────────────────────────────────

@router.get("/livez")
async def livez():
    """Ultra-light liveness probe. Async, so it runs directly on the event loop
    and never queues behind the sync-route threadpool — a sync-route burst can't
    make the app look dead. Point platform/uptime health checks here; use /health
    for the richer DB + soccer-readiness diagnostics."""
    return {"status": "ok"}


@router.get("/health")
def health():
    db_ok = False
    db_msg = "no DATABASE_URL configured"
    if db.engine is not None:
        try:
            with db.engine.connect() as conn:
                conn.execute(text("SELECT 1"))
            db_ok = True
            db_msg = "connected"
        except Exception as exc:
            db_msg = str(exc)
    # v3 soccer readiness: confirms the new modules and competition map loaded.
    soccer_status = {"ready": False, "competitions": 0, "bsd_token": False, "radar_running": False}
    try:
        from score365_soccer_adapter import _COMPETITION_MAP, PRIMARY_SOURCE
        soccer_status["competitions"] = len(_COMPETITION_MAP)
        soccer_status["ready"] = len(PRIMARY_SOURCE) >= 10
        soccer_status["bsd_token"] = bool(os.environ.get("BZZOIRO_API_TOKEN", "").strip())
        try:
            import soccer_monitor
            soccer_status["radar_running"] = soccer_monitor.is_radar_running()
        except Exception as exc:
            log.debug("health: soccer radar status unavailable: %s", exc)
    except Exception as exc:
        soccer_status["error"] = str(exc)[:120]
    return {
        "status": "ok",
        "version": "v3-p3.0",
        "db": {"connected": db_ok, "detail": db_msg},
        "soccer": soccer_status,
    }
