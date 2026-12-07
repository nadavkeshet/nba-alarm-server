"""Game lists for the app: leagues, per-league games, and the /feed batch
with its caches, its shared thread pools and the startup pre-warm."""
import logging
import time
from concurrent.futures import ThreadPoolExecutor as _ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Query

from monitor import get_games_for_date
from routers.common import _yyyymmdd_to_iso


log = logging.getLogger("nba_monitor")
router = APIRouter()


# ── Data Endpoints ─────────────────────────────────────────────────────────────

@router.get("/leagues")
def leagues():
    """Return available leagues."""
    from score365_adapter import LEAGUES
    return {"leagues": [
        {"id": key, "name": cfg["name"], "country": cfg["country"]}
        for key, cfg in LEAGUES.items()
    ]}


@router.get("/games")
def games(
    date: str | None = None,
    league: str = "nba",
    tz: str | None = None,
):
    """Return games for a given date (YYYYMMDD) and league. Defaults to today NBA.

    Routes through the basketball_source cascade (BSD primary, 365scores
    fallback) for leagues we've migrated. Falls back to the legacy
    `get_games_for_date` path for anything not yet routed (e.g. legacy
    direct calls used by monitor.py).
    """
    import basketball_source as _bb
    iso_date = _yyyymmdd_to_iso(date)
    try:
        games = _bb.get_basketball_games(league, date_iso=iso_date, tz=tz)
        return {"games": games, "league": league, "date": iso_date, "tz": tz}
    except Exception as exc:
        # Defensive fallback so the schedule never goes black during
        # rollout. Removable once BSD basketball is proven in prod.
        log.warning("basketball_source failed for %s/%s: %s — falling back to legacy",
                       league, iso_date, exc)
        return {"games": get_games_for_date(date, league=league)}


# ── Feed batch (one-shot fan-out + empty-result memoization) ────────────────
#
# The app's schedule feed asks for ~50 days × ~15 leagues. As individual
# requests that's hundreds of round-trips on a cold launch, and each soccer
# miss re-cascades 2-3 upstream sources — enough to saturate a small instance
# (observed: health checks timing out under the stampede). /feed collapses the
# whole grid into ONE request, fans it out server-side (next to the upstreams),
# and remembers empty (league, date) results so off-season dates stop
# re-cascading every load.

_empty_feed_cache: dict[str, float] = {}   # "sport|league|iso" -> monotonic expiry

# ONE shared, bounded pool for all /feed fan-out. A per-request pool meant
# ~6 concurrent /feed calls (the app fans out per-date) each spawned 16 worker
# threads = ~96 upstream calls in flight, which exhausted the small dev box and
# made even /health time out. A single capped pool bounds total upstream
# concurrency no matter how many feed requests land at once.
# Bounded a bit lower than before: combined with the result cache below, most
# feed requests are cache hits and never touch the pool, so a smaller pool keeps
# the (small) box from thrashing when a cold scroll-back lands.
_FEED_POOL = _ThreadPoolExecutor(max_workers=10, thread_name_prefix="feed")

# ONE shared, bounded pool for watch-score computation. Each compute makes 2-3
# BSD HTTP calls (sometimes a 20s play-by-play fetch), so a per-request pool meant
# a first run asking for many dates spawned hundreds of threads at once and OOM'd
# the box. A single small pool caps total upstream concurrency no matter how many
# /watch-scores requests land together.
_WATCH_POOL = _ThreadPoolExecutor(max_workers=4, thread_name_prefix="watch")

# ONE shared, bounded pool for the basketball summary fan-out (detail + team-stats
# + box-score, 3 calls). Was a fresh per-request pool, so concurrent summary opens
# multiplied threads on top of the request pool — same explosion the pools above
# fix. Tasks are leaf HTTP calls (no re-submission), so a bounded shared pool is
# deadlock-safe; results are gathered inside the block, so it's reused not closed.
_SUMMARY_POOL = _ThreadPoolExecutor(max_workers=6, thread_name_prefix="bbsummary")
# Only auto-compute scores for the last few days; older history is read from the
# DB if already persisted, else computed lazily per match (so a cold first run
# can't trigger hundreds of synchronous score computations).
_WATCH_AUTO_DAYS = 3


def _watch_date_is_recent(game_date: str) -> bool:
    try:
        from monitor import _eastern_today
        from datetime import date as _date
        today = _eastern_today()
        td = _date(int(today[0:4]), int(today[4:6]), int(today[6:8]))
        cutoff = (td - timedelta(days=_WATCH_AUTO_DAYS)).strftime("%Y%m%d")
        return game_date >= cutoff
    except Exception:
        return True

# Result cache for NON-empty feed days. Past dates are immutable (final scores)
# so they're cached for hours — this is the fix for "loading old games" being
# slow/crashy: scrolling back used to re-fetch upstream AND re-normalize every
# single request. Keyed "bb|league|iso" / "sc|league|iso" -> (expiry, payload).
_feed_cache: dict[str, tuple[float, list]] = {}
_FEED_CACHE_MAX = 6000


def _feed_empty_ttl(iso_date: str) -> float:
    """Past dates never gain games retroactively (cache long); today/future can
    still pick up newly scheduled fixtures (cache short)."""
    try:
        from monitor import _eastern_today
        today_iso = _yyyymmdd_to_iso(_eastern_today()) or ""
        if iso_date and iso_date < today_iso:
            return 24 * 3600.0
    except Exception as exc:
        log.debug("feed TTL: date compare failed: %s", exc)
    return 900.0                            # 15 min


def _feed_today_iso(tz: str | None) -> str:
    """Today's date in the REQUEST tz (falls back to US-Eastern, then UTC)."""
    if tz:
        try:
            from zoneinfo import ZoneInfo
            return datetime.now(ZoneInfo(tz)).date().isoformat()
        except Exception as exc:
            log.debug("feed: bad client tz %r: %s", tz, exc)
    try:
        from monitor import _eastern_today
        return _yyyymmdd_to_iso(_eastern_today()) or ""
    except Exception:
        return datetime.now(UTC).date().isoformat()


def _feed_ttl(iso_date: str, tz: str | None = None) -> float:
    """TTL for a NON-empty feed day. Past = long (final scores don't change),
    today = short (live scores), future = medium (fixtures stable).

    "Today" is resolved in the REQUEST tz, not US-Eastern. Otherwise a match near
    the UTC boundary (e.g. a 00:00 UTC kickoff = today in Israel but yesterday in
    Eastern) reads as a FUTURE fixture, gets a multi-hour cache, and a feed cached
    before kickoff keeps showing it as scheduled (no score) for hours."""
    try:
        today_iso = _feed_today_iso(tz)
        if iso_date and today_iso and iso_date < today_iso:
            return 12 * 3600.0
        if iso_date == today_iso:
            return 75.0
    except Exception as exc:
        log.debug("feed soccer TTL: date compare failed: %s", exc)
    return 6 * 3600.0


def _feed_cache_get(key: str) -> list | None:
    hit = _feed_cache.get(key)
    if hit is not None and time.monotonic() < hit[0]:
        return hit[1]
    return None


def _feed_cache_put(key: str, payload: list, ttl: float) -> None:
    if len(_feed_cache) >= _FEED_CACHE_MAX:
        # Evict the soonest-to-expire quarter to bound memory.
        victims = sorted(_feed_cache, key=lambda k: _feed_cache[k][0])[: _FEED_CACHE_MAX // 4 + 1]
        for k in victims:
            _feed_cache.pop(k, None)
    _feed_cache[key] = (time.monotonic() + ttl, payload)


def _feed_basketball(league: str, iso_date: str, tz: str | None) -> list[dict]:
    key = f"bb|{league}|{iso_date}"
    exp = _empty_feed_cache.get(key)
    if exp is not None and time.monotonic() < exp:
        return []
    cached = _feed_cache_get(key)
    if cached is not None:
        return cached
    try:
        import basketball_source as _bb
        games, trustworthy = _bb.get_basketball_games_status(league, date_iso=iso_date, tz=tz)
    except Exception as exc:
        log.warning("feed: basketball %s/%s failed: %s", league, iso_date, exc)
        return []
    if not games:
        # Only cache "no games" when a source confirmed it (see _feed_soccer):
        # an all-sources-errored empty must not stick for 15 minutes.
        if trustworthy:
            _empty_feed_cache[key] = time.monotonic() + _feed_empty_ttl(iso_date)
    else:
        # Live day → short TTL regardless of date classification (see _feed_soccer):
        # an in-progress game read as a future fixture would otherwise freeze for hours.
        has_live = any((g.get("status") or {}).get("type", {}).get("state") == "in" for g in games)
        _feed_cache_put(key, games, 25.0 if has_live else _feed_ttl(iso_date, tz))
    return games


def _feed_soccer(league: str, iso_date: str, tz: str | None) -> list[dict]:
    import demo_data
    if demo_data.DEMO_ENABLED and league == "world_cup":
        return demo_data.games()    # screenshot session: always show the staged WC matches
    key = f"sc|{league}|{iso_date}"
    exp = _empty_feed_cache.get(key)
    if exp is not None and time.monotonic() < exp:
        return []
    cached = _feed_cache_get(key)
    if cached is not None:
        return cached
    try:
        import soccer_source as _ss
        matches, trustworthy = _ss.get_soccer_matches_status(league, date_iso=iso_date, tz=tz)
    except Exception as exc:
        log.warning("feed: soccer %s/%s failed: %s", league, iso_date, exc)
        return []
    if not matches:
        # Only memoize "no games" when a source actually CONFIRMED it. An
        # untrustworthy empty (every upstream errored — e.g. a transient 429)
        # must not be cached, or one hiccup hides real fixtures for 15 minutes
        # (this is what made World Championship days vanish from /feed while /soccer/games
        # — which never caches — kept serving them).
        if trustworthy:
            _empty_feed_cache[key] = time.monotonic() + _feed_empty_ttl(iso_date)
    else:
        # A day holding a LIVE match must stay fresh regardless of how _feed_ttl
        # classifies the calendar date. _feed_ttl keys "today" off US-Eastern, but
        # the feed is requested in the user's tz — a match near the UTC boundary
        # (e.g. a 22:00 UTC friendly = next-day in Israel, same-day in Eastern)
        # reads as a FUTURE fixture and otherwise caches for HOURS, freezing the
        # live minute/score.
        live = {"live", "ht", "et", "pens"}
        has_live = any((m.get("status") or "") in live for m in matches)
        _feed_cache_put(key, matches, 25.0 if has_live else _feed_ttl(iso_date, tz))
    return matches


def _feed_date_range(frm: str, to: str) -> list[str]:
    """Inclusive YYYYMMDD list between frm and to, capped to 120 days.

    Accepts both compact `YYYYMMDD` (what the app sends) and dashed `YYYY-MM-DD`
    so a caller passing ISO dates isn't silently coerced to "today" — that
    foot-gun made dashed-date probes look like an empty schedule.
    """
    from datetime import date as _date
    def _parse(s: str):
        s = (s or "").strip().replace("-", "")   # tolerate YYYY-MM-DD
        return _date(int(s[0:4]), int(s[4:6]), int(s[6:8]))
    try:
        d0, d1 = _parse(frm), _parse(to)
    except Exception:
        return []
    if d1 < d0:
        d0, d1 = d1, d0
    out: list[str] = []
    cur = d0
    while cur <= d1 and len(out) < 120:
        out.append(cur.strftime("%Y%m%d"))
        cur += timedelta(days=1)
    return out


# Pre-warm window: today-2 through +3 days. Covers the client's first-run
# prefetch range (today +/-2) so even the very first user after a deploy gets a
# fully warm window. Future days cache for 6h and past days 12-24h, so the warm
# survives well past boot; today caches ~75s but a fresh-deploy user usually
# lands within that. tz is the primary audience (and the 365 client's default) —
# the _feed_cache is tz-keyless, so this just makes the server, not the first
# random client, decide day-grouping for the TTL (a pre-existing tradeoff).
_PREWARM_OFFSETS = range(-2, 4)
_PREWARM_TZ = "Asia/Jerusalem"


def _prewarm_feed_cache() -> None:
    """Prime `_feed_cache` for the popular leagues around today so the first
    client after a (re)deploy paints from cache instead of triggering a cold
    upstream cascade. Runs once at startup in a daemon thread; uses the shared
    `_FEED_POOL` so it can't explode threads, and tolerates per-item failures.
    A brief settle delay lets the monitors/alarm restore finish booting first.
    """
    try:
        time.sleep(5)   # let boot settle before the warm burst
        from datetime import date as _d
        from monitor import _eastern_today
        from score365_soccer_adapter import DEFAULT_LEAGUE_ORDER

        t = _eastern_today()
        base = _d(int(t[0:4]), int(t[4:6]), int(t[6:8]))
        dates = [(base + timedelta(days=off)).strftime("%Y-%m-%d") for off in _PREWARM_OFFSETS]
        # All basketball leagues we surface are 365-sourced.
        bb_leagues = ["nba", "euroleague", "eurocup", "bcl", "winner_league"]
        sc_leagues = list(DEFAULT_LEAGUE_ORDER)

        work: list[tuple[str, str, str]] = []
        for iso in dates:
            work += [("bb", lg, iso) for lg in bb_leagues]
            work += [("sc", lg, iso) for lg in sc_leagues]

        def _warm(item: tuple[str, str, str]) -> None:
            kind, lg, iso = item
            try:
                if kind == "bb":
                    _feed_basketball(lg, iso, _PREWARM_TZ)
                else:
                    _feed_soccer(lg, iso, _PREWARM_TZ)
            except Exception as exc:
                log.debug("feed prewarm %s %s %s failed: %s", kind, lg, iso, exc)

        list(_FEED_POOL.map(_warm, work))
        log.info("feed cache prewarmed: %d (league,date) pairs over %d days", len(work), len(dates))
    except Exception as exc:
        log.warning("feed cache prewarm skipped: %s", exc)


@router.get("/feed")
def feed(
    frm: str = Query("", alias="from"),
    to: str = "",
    basketball: str = "",
    football: str = "",
    tz: str | None = None,
):
    """One-shot schedule fan-out across many leagues and a date range.

    Query params:
      from, to     YYYYMMDD inclusive range (defaults to today only).
      basketball   comma-separated basketball league slugs (client's catalog).
      football     comma-separated soccer league slugs.
      tz           IANA tz to anchor the calendar-day filter.

    Leagues come from the client because LeagueCatalog is the source of truth
    and the server's basketball set differs. Returns a flat item list so the
    app maps it 1:1 onto its progressive accumulator; the per-item games/matches
    payloads are byte-for-byte what /games and /soccer/games return.
    """
    bb_leagues = [s.strip() for s in basketball.split(",") if s.strip()]
    sc_leagues = [s.strip() for s in football.split(",") if s.strip()]
    dates = _feed_date_range(frm, to)
    if not dates:
        from monitor import _eastern_today
        dates = [_eastern_today()]

    work: list[tuple[str, str, str, str]] = []   # (sport, league, yyyymmdd, iso)
    for d in dates:
        iso = _yyyymmdd_to_iso(d) or d
        for lg in bb_leagues:
            work.append(("basketball", lg, d, iso))
        for lg in sc_leagues:
            work.append(("football", lg, d, iso))

    def _one(item: tuple[str, str, str, str]):
        sport, lg, d, iso = item
        if sport == "basketball":
            return (sport, lg, d, "games", _feed_basketball(lg, iso, tz))
        return (sport, lg, d, "matches", _feed_soccer(lg, iso, tz))

    items: list[dict] = []
    if work:
        # Submit to the shared bounded pool (NOT a fresh per-request pool) so
        # concurrent /feed calls can't explode the thread count.
        for sport, lg, d, payload_key, payload in _FEED_POOL.map(_one, work):
            if not payload:
                continue
            items.append({"sport": sport, "league": lg, "date": d, payload_key: payload})

    return {"items": items, "tz": tz}
