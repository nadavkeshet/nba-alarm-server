"""Watch scores: how worth-watching a game is, cached in memory and persisted once final."""
import logging
import time
from datetime import UTC, datetime

from fastapi import APIRouter
from sqlalchemy.orm import Session

import db
from db import WatchScoreCacheDB
from monitor import get_games_for_date
from routers.common import _yyyymmdd_to_iso
from routers.feed import _WATCH_POOL, _watch_date_is_recent


log = logging.getLogger("nba_monitor")
router = APIRouter()


# ── Watch Score (in-memory cache, keyed by "DATE_HOME_AWAY") ─────────────────

_watch_score_cache: dict[str, dict] = {}


def _get_cached_watch_score(home: str, away: str, date_str: str, league: str) -> dict | None:
    key = f"{league}_{date_str}_{home}_{away}"
    return _watch_score_cache.get(key)


def _watch_cache_fresh(entry: dict) -> bool:
    """Final scores are permanent; live scores refresh every 45 s."""
    if not entry.get("live"):
        return True
    return (time.monotonic() - entry.get("_ts", 0.0)) < 45.0


def _cache_watch_score(home: str, away: str, date_str: str, league: str, result, *, live: bool = False) -> dict:
    entry = {
        "score": result.score,
        "tension": result.tension_score,
        "flow": result.flow_score,
        "clutch": result.clutch_score,
        "overtime": result.overtime,
        "buzzer_beater": result.buzzer_beater,
        "live": live,
        "_ts": time.monotonic(),
    }
    key = f"{league}_{date_str}_{home}_{away}"
    _watch_score_cache[key] = entry
    return entry


def _entry_from_db_row(row: "WatchScoreCacheDB") -> dict:
    """A persisted final score reads back as a fresh, non-live cache entry."""
    return {
        "score": row.score,
        "tension": row.tension,
        "flow": row.flow,
        "clutch": row.clutch,
        "overtime": bool(row.overtime),
        "buzzer_beater": bool(row.buzzer_beater),
        "live": False,
        "_ts": time.monotonic(),
    }


def _load_persisted_watch_scores(league: str, date_str: str) -> dict[str, dict]:
    """All persisted final scores for one (league, date), keyed "HOME_AWAY".

    One query, so seeding a whole date is a single round-trip. Also warms the
    in-memory cache so repeat requests skip the DB entirely.
    """
    if db.engine is None:
        return {}
    out: dict[str, dict] = {}
    try:
        with Session(db.engine) as session:
            rows = session.query(WatchScoreCacheDB).filter_by(
                league=league, date=date_str).all()
            for r in rows:
                entry = _entry_from_db_row(r)
                out[f"{r.home}_{r.away}"] = entry
                _watch_score_cache[f"{league}_{date_str}_{r.home}_{r.away}"] = entry
    except Exception as exc:
        log.warning("watch-scores: persisted load failed (%s/%s): %s", league, date_str, exc)
    return out


def _persist_watch_score(league: str, date_str: str, home: str, away: str, entry: dict) -> None:
    """Upsert a final score. No-op for live scores or when no DB is configured."""
    if db.engine is None or entry.get("live"):
        return
    key = f"{league}_{date_str}_{home}_{away}"
    try:
        with Session(db.engine) as session:
            row = session.get(WatchScoreCacheDB, key)
            if row is None:
                row = WatchScoreCacheDB(id=key, league=league, date=date_str,
                                        home=home, away=away)
                session.add(row)
            row.score         = entry.get("score")
            row.tension       = entry.get("tension")
            row.flow          = entry.get("flow")
            row.clutch        = entry.get("clutch")
            row.overtime      = bool(entry.get("overtime"))
            row.buzzer_beater = bool(entry.get("buzzer_beater"))
            row.computed_at   = datetime.now(UTC)
            session.commit()
    except Exception as exc:
        log.warning("watch-scores: persist failed (%s): %s", key, exc)


@router.get("/watch-score")
def watch_score(home: str, away: str, date: str = "", league: str = "nba"):
    """
    Calculate the smart watch score (1-10) for a finished game.
    Query params: home (team abbr), away (team abbr), date (YYYYMMDD, default today), league.
    """
    from watch_score import calculate_watch_score_by_teams
    from monitor import _eastern_today
    game_date = date if date else _eastern_today()
    cached = _get_cached_watch_score(home, away, game_date, league)
    if cached and _watch_cache_fresh(cached):
        return cached
    result = calculate_watch_score_by_teams(
        home_abbr=home, away_abbr=away, date_yyyymmdd=game_date, league=league)
    if result is None:
        return {"error": "Game not found or play-by-play unavailable", "score": None}
    return _cache_watch_score(home, away, game_date, league, result)


@router.get("/watch-scores")
def watch_scores(date: str = "", league: str = "nba", tz: str | None = None):
    """
    Batch: return watch scores for all finished games on a date for a league.
    Returns: { "scores": { "DEN_SA": { "score": 8.8, ... }, ... } }
    Cached in-memory — subsequent requests are instant.
    """
    from watch_score import calculate_watch_score_by_teams
    from monitor import _eastern_today
    game_date = date if date else _eastern_today()
    recent = _watch_date_is_recent(game_date)

    # Use the SAME game source as the schedule feed (BSD-primary cascade), not
    # the legacy `get_games_for_date` — which no longer surfaces BSD games,
    # so BSD-sourced leagues (NBA, etc.) yielded zero games here and never got a
    # watch-score badge. Going through basketball_source also guarantees the
    # team abbreviations (and tz day-bucket) match the cards' lookup key exactly.
    import basketball_source as _bb
    try:
        events = _bb.get_basketball_games(
            league, date_iso=_yyyymmdd_to_iso(game_date), tz=tz)
    except Exception as exc:
        log.warning("watch-scores: basketball_source failed (%s/%s): %s — legacy fallback",
                    league, game_date, exc)
        events = get_games_for_date(game_date, league=league)

    # One round-trip seeds every persisted final score for the date (permanent,
    # survives restarts/deploys). Misses fall through to compute below.
    persisted = _load_persisted_watch_scores(league, game_date)

    results: dict[str, dict] = {}
    todo: list[tuple[str, str, str, str]] = []   # (home, away, gid, state) to compute

    for event in events:
        try:
            state = event.get("status", {}).get("type", {}).get("state", "")
            if state not in ("post", "in"):     # skip pre-game; score live + final
                continue
            comp = (event.get("competitions") or [{}])[0]
            home_abbr, away_abbr = "", ""
            for c in comp.get("competitors", []):
                abbr = c.get("team", {}).get("abbreviation", "")
                if c.get("homeAway") == "home":
                    home_abbr = abbr
                else:
                    away_abbr = abbr
            if not home_abbr or not away_abbr:
                continue

            key = f"{home_abbr}_{away_abbr}"
            # Fresh in-memory hit (covers live within 45 s and final).
            cached = _get_cached_watch_score(home_abbr, away_abbr, game_date, league)
            if cached and _watch_cache_fresh(cached):
                results[key] = cached
                continue
            # Persisted final score — permanent, only valid once the game is over.
            if state == "post" and key in persisted:
                results[key] = persisted[key]
                continue

            # Already-persisted scores are returned above. Only AUTO-compute
            # misses for recent days; older history stays read-only here and is
            # computed lazily per match — this is what stops a cold first run
            # from triggering a mass synchronous compute that OOM'd the box.
            if recent:
                gid = str(event.get("id") or "")
                todo.append((home_abbr, away_abbr, gid, state))
        except Exception as exc:
            log.warning("watch-scores entry failed: %s", exc)
            continue

    # Compute the misses in parallel — each calculate_* makes 2-3 BSD HTTP calls,
    # so this is I/O-bound and threads overlap the waits (serial was the dominant
    # cost on a cold date).
    def _compute(item: tuple[str, str, str, str]):
        home_abbr, away_abbr, gid, state = item
        try:
            # 365scores is the sole basketball source. The 365 play-by-play path
            if gid.startswith("s365-"):
                from watch_score import calculate_watch_score as _calc_ws
                result = _calc_ws(int(gid[5:]), league=league)
            elif state == "post":
                result = calculate_watch_score_by_teams(
                    home_abbr=home_abbr, away_abbr=away_abbr,
                    date_yyyymmdd=game_date, league=league)
            else:
                result = None
        except Exception:
            result = None
        return (home_abbr, away_abbr, state, result)

    if todo:
        # Shared, bounded pool (NOT a fresh per-request pool) so concurrent
        # /watch-scores requests on a cold first run can't explode the thread /
        # connection count and OOM the box.
        for home_abbr, away_abbr, state, result in _WATCH_POOL.map(_compute, todo):
                if not result:
                    continue
                live = (state == "in")
                entry = _cache_watch_score(
                    home_abbr, away_abbr, game_date, league, result, live=live)
                results[f"{home_abbr}_{away_abbr}"] = entry
                if not live:                  # finished → persist permanently
                    _persist_watch_score(league, game_date, home_abbr, away_abbr, entry)

    return {"scores": results}
