"""Clutch Alarm API server: the FastAPI app and its startup.

- `lifespan` prepares the database and caches, then starts the monitors:
  the basketball radar (monitor.py), the football radar (soccer_monitor.py),
  the BSD live socket, and the one-shot alarm poller (alarm_poller.py).
- The endpoints live in routers/, one module per area. They are included
  below in the order their routes were registered when they all lived in
  this file; shipped apps depend on that route table.

Database layer: db.py; the monitors reach it through store.py callbacks.
Run a single worker: the monitors live in this process (see ARCHITECTURE.md).
"""
import asyncio
import logging
import os
import threading
import time
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session

# Engine, ORM models and schema setup. Read db.engine at call time: tests
# point it at a throwaway database.
import db
from alarm_poller import _alarm_poller
from db import (
    Alarm,
    SoccerAlarmDB,
    SoccerFavoriteCompetitionDB,
    SoccerFavoritePlayerDB,
    SoccerFavoriteTeamDB,
    SoccerHistoricPrefDB,
    _init_db,
    _migrate_team_ids_to_365,
)
import source_watch
from monitor import (
    _ensure_radar_running,
    _fire_once,
    _send_admin_push,
    clear_stale_state,
    get_today_games,
    register_db_check_fired,
    register_db_deactivate,
    register_db_get_all_users,
    register_db_get_user_language,
    register_db_invalidate_token,
    register_db_persist_fired,
    register_db_save_notification,
    update_all_rosters,
)
from routers import (
    active_monitors,
    admin,
    alarms,
    basketball,
    calendar,
    feed,
    pause,
    search,
    settings,
    soccer,
    soccer_alarms,
    soccer_favorites,
    system,
    testing,
    watch_scores,
)
from routers.feed import _prewarm_feed_cache
from store import (
    _check_fired_alert_in_db,
    _cleanup_prefixed_alarms,
    _deactivate_db_alarm,
    _get_all_users_for_radar,
    _get_user_language_from_db,
    _invalidate_push_token,
    _load_fired_alerts_from_db,
    _persist_fired_alert,
    _purge_old_alarms,
    _save_notification,
)

log = logging.getLogger("nba_monitor")


# ── Monitor callbacks: monitor.py reaches the database through store.py ──────

register_db_deactivate(_deactivate_db_alarm)
register_db_invalidate_token(_invalidate_push_token)
register_db_save_notification(_save_notification)
register_db_get_user_language(_get_user_language_from_db)
register_db_persist_fired(_persist_fired_alert)
register_db_check_fired(_check_fired_alert_in_db)
register_db_get_all_users(_get_all_users_for_radar)


# ── App Lifespan ───────────────────────────────────────────────────────────────


def _restart_alarm_threads_from_db() -> None:
    """
    On startup: expire alarms whose game_date is more than a day in the past
    (their game is over and was never matched). Newer alarms are left active —
    the poller will pick them up on its next tick and either fire or expire
    them per (date, league) without any NBA-only assumptions.
    """
    if db.engine is None:
        return
    try:
        with Session(db.engine) as session:
            active_alarms = (
                session.query(Alarm)
                .filter(Alarm.is_active.is_(True))
                .all()
            )
            if not active_alarms:
                return

            yesterday_str = (datetime.now(UTC) - timedelta(hours=5, days=1)).strftime("%Y%m%d")
            expired = 0
            for row in active_alarms:
                if row.game_date and row.game_date < yesterday_str:
                    row.is_active = False
                    expired += 1
            if expired:
                session.commit()
                log.info("STARTUP: expired %d stale alarm(s) (game_date older than yesterday).", expired)

            count = session.query(Alarm).filter(Alarm.is_active.is_(True)).count()
        if count:
            log.info("STARTUP: %d active DB alarm(s) will be handled by the poller.", count)
    except Exception as exc:
        log.error("STARTUP: failed to expire stale alarms – %s", exc)


def _bsd_ws_sub_manager_loop() -> None:
    """Keep the BSD WS subscription set in sync with the set of currently-
    live BSD events. Re-syncs every 30 s.

    Sources of "live" events:
      - Soccer: `bzzoiro_adapter.live_events()` (football).
      - Basketball: `bsd_basketball.live_events()`.

    BSD caps subscriptions at 10 per socket, so we prioritize by
    "is this event referenced by an active alarm?" — those go first, then
    fill remaining slots with whatever else is live.

    The helper runs in a normal thread (not asyncio) so it can call the
    sync BSD REST adapters without trampoline overhead.
    """
    import bsd_websocket
    import bzzoiro_adapter as _bsd_soccer

    log.info("BSD WS sub-manager started (30s sync cycle)")
    while True:
        try:
            ws = bsd_websocket.client()
            if ws._fatal_auth_error:
                # Subscription not active — no work to do
                time.sleep(60)
                continue

            # Live football events (the default fill).
            # Soccer only — BSD basketball was disconnected (all basketball is
            # 365-sourced now), so the WS only tracks live football events.
            live_eids: set[int] = set()
            try:
                for e in _bsd_soccer.live_events() or []:
                    eid = e.get("id")
                    if isinstance(eid, int):
                        live_eids.add(eid)
            except Exception as exc:
                log.debug("BSD soccer live_events failed in sub-manager: %s", exc)

            # PRIORITY: matches referenced by an active soccer alarm MUST stay
            # subscribed. Otherwise sync_subscriptions evicts them, the monitor
            # then polls stale REST and never sees the state change while no
            # client is viewing — so the alarm only fired once the user opened
            # the card and /soccer/live re-subscribed it. This is the
            # alarm-priority the docstring always promised but never did.
            alarm_eids: set[int] = set()
            try:
                with Session(db.engine) as session:
                    rows = session.query(SoccerAlarmDB.match_id).filter(
                        SoccerAlarmDB.is_active.is_(True),
                        SoccerAlarmDB.match_id.isnot(None),
                    ).all()
                for (mid,) in rows:
                    if mid and mid.startswith("bsd-") and mid[4:].isdigit():
                        alarm_eids.add(int(mid[4:]))
            except Exception as exc:
                log.debug("sub-manager: active-alarm scan failed: %s", exc)

            # Fill under BSD's per-socket cap, by tier: live alarm matches first
            # (must-watch), then other live events, then armed matches not yet
            # live (catch kickoff). Stable (smallest id first) within each tier.
            cap = bsd_websocket.MAX_SUBS_PER_SOCKET
            desired: set[int] = set()
            for tier in (sorted(alarm_eids & live_eids),
                         sorted(live_eids - alarm_eids),
                         sorted(alarm_eids - live_eids)):
                for eid in tier:
                    if len(desired) >= cap:
                        break
                    desired.add(eid)

            ws.sync_subscriptions(desired)
        except Exception as exc:
            log.warning("WS sub-manager iteration crashed: %s", exc)
        time.sleep(30)


def _seed_soccer_search_index() -> None:
    """Seed soccer team search accumulator from league standings on startup.

    BSD leagues → BSD standings API (authoritative, available even off-season).
    All leagues → 365scores standings as a reliable fallback / supplement,
    since it covers all competitions including playoff rounds.
    """
    try:
        from score365_soccer_adapter import (
            BSD_COMPETITION_IDS,
            COMPETITION_IDS as S365_IDS,
            soccer_league_standings,
        )
        import bzzoiro_adapter as _bsd
        from search_index import remember_soccer_team

        # ── BSD leagues: use BSD standings (authoritative) ──
        for slug, league_id in BSD_COMPETITION_IDS.items():
            try:
                raw = _bsd.league_standings(league_id)
                if not raw:
                    continue
                rows = raw.get("standings") or raw.get("table") or raw.get("rows") or []
                for row in rows:
                    team = row.get("team") if isinstance(row.get("team"), dict) else {}
                    tid  = str(team.get("id") or row.get("team_id") or row.get("id") or "")
                    name = team.get("name") or row.get("team_name") or ""
                    if tid and name:
                        crest = f"https://sports.bzzoiro.com/img/team/{tid}/"
                        remember_soccer_team(tid, name, crest=crest, competition=slug)
            except Exception as e:
                log.debug("soccer seed (BSD standings) skipped for %s: %s", slug, e)

        # ── All leagues: supplement with 365scores standings ──
        # Covers non-BSD leagues (ligat_haal, euros) and fills any gaps from BSD.
        # 365scores standings always reflect the current-season roster, including
        # teams that only appear in playoff rounds not seen in recent game data.
        for slug, comp_id in S365_IDS.items():
            try:
                competitors = soccer_league_standings(comp_id)
                for comp in competitors:
                    tid  = str(comp.get("id") or "")
                    name = comp.get("name") or ""
                    if tid and name:
                        crest = f"https://imagecache.365scores.com/image/upload/d_Competitors:default1.png/Competitors/{tid}"
                        remember_soccer_team(tid, name, crest=crest, competition=slug)
            except Exception as e:
                log.debug("soccer seed (365 standings) skipped for %s: %s", slug, e)

    except Exception as e:
        log.warning("soccer search index seeding failed: %s", e)


# Max concurrent sync (`def`) route handlers. FastAPI runs every non-async
# endpoint on AnyIO's worker threadpool, which defaults to only 40 tokens — so a
# first-run burst of ~100 clients could park all 40 on slow upstream waits and
# queue everything behind them, including /health (observed: health checks timing
# out under stampedes). Upstream fan-out is separately bounded by the shared
# _FEED_POOL/_WATCH_POOL/_DETAIL_POOL/_SUMMARY_POOL, so the route handlers
# themselves are mostly fast cache reads or short pool waits; raising this cap
# just lets more be in flight at once without exploding upstream concurrency.
_SYNC_THREAD_LIMIT = int(os.environ.get("SYNC_THREAD_LIMIT", "96"))


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # ── Startup ──
    # Raise the sync-route concurrency cap before any traffic arrives. Must run
    # inside the event loop (it is — lifespan is async), and we only ever raise
    # the limit, never lower it below borrowed tokens. Single uvicorn worker is
    # deliberate: extra workers would each re-run this lifespan and duplicate the
    # radar jobs / BSD websocket below, double-firing alarm notifications.
    try:
        import anyio.to_thread
        anyio.to_thread.current_default_thread_limiter().total_tokens = _SYNC_THREAD_LIMIT
        log.info("sync-route thread limiter raised to %d", _SYNC_THREAD_LIMIT)
    except Exception as lim_exc:
        log.warning("could not raise sync-route thread limiter: %s", lim_exc)

    _init_db()
    _migrate_team_ids_to_365()  # legacy legacy/API-Basketball → 365scores
    _load_fired_alerts_from_db()   # hydrate dedup set before radar starts
    _purge_old_alarms()            # delete inactive alarms older than 7 days
    _cleanup_prefixed_alarms()     # expire pre-fix bsd-*/s365-* alarms
    clear_stale_state()
    _restart_alarm_threads_from_db()
    threading.Thread(target=update_all_rosters, daemon=True).start()
    # Pre-warm games cache so /games is ready immediately after startup
    threading.Thread(target=get_today_games, daemon=True).start()
    # Seed soccer team search index from standings so /search works on cold start
    threading.Thread(target=_seed_soccer_search_index, daemon=True).start()
    # Prime the /feed result cache around today so the first client after a
    # (re)deploy never hits a fully cold upstream cascade.
    threading.Thread(target=_prewarm_feed_cache, daemon=True).start()
    # Radar reads all users directly from DB — always start it
    _ensure_radar_running()
    # Opt-in (ADMIN_PUSH_ON_START=1): a push to the admin phone proving the
    # source-watch alert path works end to end. Off the startup path.
    threading.Thread(target=source_watch.startup_ping, args=(_send_admin_push,), daemon=True).start()
    # v3 soccer radar (event-driven). Wired with our existing FCM helper + dedup.
    try:
        import soccer_monitor
        from monitor import _send_push_notification
        soccer_monitor.wire(
            send_push=_send_push_notification,
            get_user_language=_get_user_language_from_db,
            fire_once=_fire_once,
            db_engine=db.engine,
            alarm_model=SoccerAlarmDB,
            comp_follow_model=SoccerFavoriteCompetitionDB,
            team_follow_model=SoccerFavoriteTeamDB,
            player_follow_model=SoccerFavoritePlayerDB,
            soccer_historic_model=SoccerHistoricPrefDB,
        )
        soccer_monitor.start_soccer_radar()
        log.info("soccer radar wired and started")
    except Exception as soccer_exc:
        log.warning("soccer radar not started: %s", soccer_exc)

    # BSD live WebSocket client — pushes per-event deltas instead of
    # forcing monitor.py to poll REST every few seconds. The client itself
    # exits cleanly if the BSD subscription isn't active; the sub-manager
    # below keeps the desired subscription set in sync with currently-
    # live BSD events for both soccer and basketball.
    try:
        import bsd_websocket
        bsd_websocket.client()  # starts the singleton
        threading.Thread(target=_bsd_ws_sub_manager_loop,
                         name="bsd-ws-sub-manager", daemon=True).start()
        log.info("BSD live WS client started")
    except Exception as ws_exc:
        log.warning("BSD WS not started: %s", ws_exc)

    # Start the async DB poller
    poller_task = asyncio.create_task(_alarm_poller())

    yield  # server is running

    # ── Shutdown ──
    poller_task.cancel()
    try:
        await poller_task
    except asyncio.CancelledError:
        pass


# ── App Instance ───────────────────────────────────────────────────────────────

app = FastAPI(title="Clutch Alarm Server", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# Route registration order matters only where two paths could match the same
# URL; this order reproduces the original single-file route table.
for _router in (system, alarms, testing, settings, feed, basketball, soccer,
                soccer_alarms, soccer_favorites, calendar, watch_scores, search,
                active_monitors, pause, admin):
    app.include_router(_router.router)


# ── Entry Point ────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8001))
    uvicorn.run("main:app", host="0.0.0.0", port=port)
