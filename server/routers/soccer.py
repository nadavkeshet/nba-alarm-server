"""Football data: matches, live state, drama score, lineups, squads, players and standings."""
import logging

from fastapi import APIRouter, HTTPException
from sqlalchemy import text

import db
import team_names_he
from routers.common import _yyyymmdd_to_iso


log = logging.getLogger("nba_monitor")
router = APIRouter()


# ── Soccer endpoints (v3) ────────────────────────────────────────────────────


@router.get("/soccer/games")
def soccer_games(
    date: str | None = None,
    league: str = "premier_league",
    tz: str | None = None,
):
    """Return soccer matches for a given date (YYYYMMDD or YYYY-MM-DD) and league.
    `league` is a slug from competition_map.json (premier_league, ucl, world_cup, etc.).
    `tz` is an IANA timezone identifier (e.g. "Asia/Jerusalem") used to anchor
    the calendar-day filter; defaults to UTC. iOS should send the device's
    current timezone so "today" matches the user's local notion of today.
    """
    import soccer_source as _ss  # late import to avoid heavy startup if soccer deps missing
    iso_date = _yyyymmdd_to_iso(date)
    matches = _ss.get_soccer_matches(league, date_iso=iso_date, tz=tz)
    import demo_data
    if demo_data.DEMO_ENABLED and league == "world_cup":
        matches = demo_data.games() + matches
    return {"matches": matches, "league": league, "date": iso_date, "tz": tz}


@router.get("/soccer/match/{canonical_id}")
def soccer_match_detail(canonical_id: str):
    """Full match payload including xG, momentum, shotmap, incidents.
    `canonical_id` is the source-tagged id ('bsd-372' or 's365-4702049')
    returned by /soccer/games.
    """
    import soccer_source as _ss
    import i18n as _i18n
    import demo_data
    if demo_data.is_demo_id(canonical_id):
        return demo_data.detail(canonical_id)
    # Redirect fabricated s365-* ids (app prefix-swap on a BSD-primary match) to
    # their real bsd-* twin so the whole summary gets real data, not an empty stub.
    canonical_id = _ss.resolve_fabricated_id(canonical_id)
    detail = _ss.get_soccer_match_detail(canonical_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="match not found")
    rh = _i18n.t_round_name(detail.get("round_name"), "he")
    if rh and rh != detail.get("round_name"):
        detail["round_name_he"] = rh
    return detail


@router.get("/soccer/match/{canonical_id}/broadcasts")
def soccer_match_broadcasts(canonical_id: str, country: str = ""):
    """Where-to-watch: TV channels carrying this match in the caller's region.
    The iOS client passes its device region (ISO-2) as `country`. BSD broadcast
    coverage is territory-sparse, so if the region has no listing we fall back to
    the global list (region_match=False) — the section is never blank when the
    match is broadcast somewhere. BSD-only — empty for s365 ids / no data."""
    import soccer_source as _ss
    canonical_id = _ss.resolve_fabricated_id(canonical_id)
    cc = (country or "").strip().upper() or None
    rows: list[dict] = []
    if cc:
        try:
            rows = _ss.get_soccer_broadcasts(canonical_id, country_code=cc)
        except Exception:
            rows = []
    region_match = bool(rows)
    if not rows:
        try:
            rows = _ss.get_soccer_broadcasts(canonical_id, country_code=None)
        except Exception:
            rows = []
    return {"match_id": canonical_id, "country": cc,
            "region_match": region_match, "broadcasts": rows}


@router.get("/soccer/match/{canonical_id}/prediction")
def soccer_match_prediction(canonical_id: str):
    """Pre-match prediction for the alarm sheet: win probabilities, the clear
    underdog if any (Sensation Watch), and a heuristic 'alert chance' for the
    Drama Radar slider. BSD-only — degrades to has_prediction=false for s365-*
    ids or when no prediction exists, so the client just hides that UI.
    """
    import soccer_source as _ss
    import drama_engine as _de

    canonical_id = _ss.resolve_fabricated_id(canonical_id)
    empty = {
        "match_id": canonical_id, "has_prediction": False,
        "win_prob": None, "underdog": None, "favorite": None,
        "has_clear_underdog": False, "alert_chance": None, "stakes": None,
    }
    detail = _ss.get_soccer_match_detail(canonical_id)
    if detail is None:
        return empty

    stakes = _de._stakes_multiplier({
        "competition": detail.get("competition"),
        "round_name": detail.get("round_name"),
        "is_derby": bool(detail.get("is_derby")),
    })
    try:
        source, native = _ss.parse_canonical_id(canonical_id)
        eid = int(native) if source == "bsd" else None
    except (ValueError, TypeError):
        eid = None
    pm = _ss.pre_match_win_prob(eid) if eid is not None else None
    if not pm:
        return {**empty, "stakes": round(stakes, 3)}

    p_home, p_draw, p_away = pm
    # Heuristic alert chance (NOT a calibrated probability): a tight 1X2 market
    # in a high-stakes, draw-prone match is more likely to produce drama.
    closeness = max(0.0, 1.0 - abs(p_home - p_away))
    raw = (0.55 * closeness
           + 0.25 * min(1.0, max(0.0, (stakes - 0.85) / 1.3))
           + 0.20 * min(1.0, p_draw / 0.30))
    chance = max(0.0, min(1.0, raw))
    band = "high" if chance >= 0.66 else ("medium" if chance >= 0.33 else "low")

    underdog_is_home = p_home < p_away
    home = detail.get("home") or {}
    away = detail.get("away") or {}
    fav_side = home if not underdog_is_home else away
    dog = _ss.resolve_underdog(canonical_id, detail=detail, pm=pm)
    return {
        "match_id": canonical_id,
        "has_prediction": True,
        "win_prob": {"home": round(p_home, 4), "draw": round(p_draw, 4), "away": round(p_away, 4)},
        "underdog": ({
            "is_home": dog["underdog_is_home"],
            "team_id": dog["underdog_team_id"],
            "team_name": dog["underdog_name"],
            "team_name_he": team_names_he.hebrew_name(dog["underdog_name"]),
            "win_prob": dog["underdog_win_prob"],
        } if dog else None),
        "favorite": {
            "is_home": not underdog_is_home,
            "team_id": str(fav_side.get("id") or ""),
            "team_name": fav_side.get("name") or "",
            "team_name_he": team_names_he.hebrew_name(fav_side.get("name")),
            "win_prob": round(max(p_home, p_away), 4),
        },
        "has_clear_underdog": dog is not None,
        "alert_chance": {"value": round(chance, 2), "band": band},
        "stakes": round(stakes, 3),
    }


@router.get("/soccer/live/{canonical_id}")
def soccer_live_snapshot(canonical_id: str):
    """Lightweight WebSocket-only live state. Zero REST calls — returns the
    in-memory WS snapshot for score, minute, per-team stats (40+ counters),
    ball position (livedata, ~5 s cadence), and consensus odds.

    Always 200. `ws_active: false` means no snapshot yet (match not tracked
    or WS not connected); iOS should fall back to the full /soccer/match
    endpoint in that case.  Only meaningful for bsd-* canonical ids.
    """
    import demo_data
    if demo_data.is_demo_id(canonical_id):
        return demo_data.live(canonical_id)
    import soccer_source as _ss
    return _ss.build_live_snapshot(_ss.resolve_fabricated_id(canonical_id))


@router.get("/soccer/drama/{canonical_id}")
def soccer_drama(canonical_id: str):
    """Return the Drama Engine breakdown for a match. Debug + iOS Drama Meter.

    Response shape:
        {
          "match_id": "bsd-372",
          "minute": 78,
          "drama": {"total": 7.4, "state": 3.6, "momentum": 2.83, "events": 0.0, "stakes": 1.15},
          "match": {...slim match payload...}
        }
    """
    import soccer_source as _ss
    import drama_engine as _de
    import demo_data
    if demo_data.is_demo_id(canonical_id):
        return demo_data.drama(canonical_id)
    # Redirect fabricated s365-* ids (app prefix-swap on a BSD-primary match) to
    # their real bsd-* twin so live enrichment runs instead of flooring at 1.0.
    canonical_id = _ss.resolve_fabricated_id(canonical_id)
    detail = _ss.get_soccer_match_detail(canonical_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="match not found")
    ctx = _de.context_from_match_detail(detail)
    # SHARED enrichment — IDENTICAL to the radar's _match_drama, so the card's
    # Drama Meter shows the same real number that fires alerts (WS win-prob swing,
    # blended live momentum, near-miss/saves thrill, pre-match upset, WC-group
    # jeopardy). Previously this endpoint had only swing + pre-match + groups and
    # missed the live momentum/thrill — a different, misleading number.
    _ss.enrich_drama_ctx(ctx, canonical_id, detail)
    score = _de.compute_drama(ctx)
    return {
        "match_id": detail.get("id"),
        "minute":   detail.get("minute"),
        "status":   detail.get("status"),
        "drama":    score.as_dict(),
        "match":    {
            "home":        detail.get("home"),
            "away":        detail.get("away"),
            "competition": detail.get("competition"),
            "round_name":  detail.get("round_name"),
        },
    }


def _drama_snapshot_series(match_id: str) -> dict[int, dict]:
    """The REAL per-minute drama meter the live radar logged for this match — the
    LATEST snapshot in each minute (these carry the WebSocket enrichment: win-prob
    swing, attack surge, near-miss/saves). Empty when the match was never monitored
    (no alarm/follow on its competition) or the DB is unavailable."""
    if db.engine is None or not match_id:
        return {}
    try:
        with db.engine.connect() as conn:
            rows = conn.execute(text(
                "SELECT DISTINCT ON (minute) minute, state_score, momentum_score, "
                "       events_score, stakes_mult, drama_total "
                "FROM drama_snapshots "
                "WHERE match_id = :mid AND minute IS NOT NULL "
                "ORDER BY minute, id DESC"
            ), {"mid": match_id}).fetchall()
        return {
            int(r[0]): {"drama": float(r[5]), "state": float(r[1]),
                        "momentum": float(r[2]), "events": float(r[3]), "stakes": float(r[4])}
            for r in rows
        }
    except Exception as exc:
        log.debug("drama snapshot series failed for %s: %s", match_id, exc)
        return {}


@router.get("/soccer/drama/{canonical_id}/timeline")
def soccer_drama_timeline(canonical_id: str, step: int = 2):
    """Per-minute Drama Engine timeline.

    Prefers the REAL meter the live radar recorded each minute (drama_snapshots —
    WebSocket-enriched), so the graph is 1:1 with what fired the alerts. Minutes
    the radar never saw (pre-monitoring, or an unmonitored match) fall back to the
    retroactive reconstruction (replaying BSD's xg_per_minute/momentum/incidents)
    so the curve stays complete.

    `step` controls granularity ONLY for the pure-reconstruction fallback; when
    real snapshots exist the timeline is per-minute.

    Response: { match_id, timeline: [{m, drama, state, momentum, events, stakes}] }
    """
    import demo_data
    if demo_data.is_demo_id(canonical_id):
        return {"match_id": canonical_id, "timeline": demo_data.drama_timeline(canonical_id)}
    import soccer_source as _ss
    import drama_engine as _de
    # Redirect fabricated s365-* ids to their real bsd-* twin (see the live-meter
    # drama route) so the timeline replays real xg/momentum instead of an empty stub.
    canonical_id = _ss.resolve_fabricated_id(canonical_id)
    detail = _ss.get_soccer_match_detail(canonical_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="match not found")
    step = max(1, min(5, step))
    snaps = _drama_snapshot_series(detail.get("id") or canonical_id)
    if snaps:
        recon = {p["m"]: p for p in _de.compute_drama_timeline(detail, step=1)}
        last = max(max(snaps), max(recon, default=0))
        timeline = []
        for m in range(1, last + 1):
            if m in snaps:
                timeline.append({"m": m, **snaps[m]})   # the real logged meter
            elif m in recon:
                timeline.append(recon[m])                # gap fill
    else:
        timeline = _de.compute_drama_timeline(detail, step=step)
    return {"match_id": detail.get("id"), "timeline": timeline}


@router.get("/soccer/team/{team_id}/matches")
def soccer_team_matches(team_id: str, league: str = "", name: str = ""):
    """All of a team's matches this season across competitions (one call).
    BSD for its leagues; 365scores for the 365-primary leagues (euros,
    ligat_haal). `league` is the team's primary league slug (used to pick the
    source). `name` is accepted for backward compatibility but unused."""
    import soccer_source as _ss
    return _ss.get_team_season(team_id, league or None, name or None)


@router.get("/soccer/team/{team_id}/squad")
def soccer_team_squad(team_id: str):
    """Official World Championship squad for a national team, each player merged to the
    club they currently play for. Empty for non-World-Cup ids / unannounced
    squads (BSD covers the current WC edition only)."""
    import soccer_source as _ss
    try:
        tid = int(team_id)
    except ValueError:
        return {"team_id": 0, "count": 0, "players": []}
    squad = _ss.national_team_squad(tid)
    for p in (squad.get("players") or []):
        if isinstance(p, dict):
            he = team_names_he.hebrew_name(p.get("club"))
            if he:
                p["club_he"] = he
    return squad


def _stamp_lineup_he(result: dict) -> dict:
    """Stamp `team_name_he` onto each lineup side so the Lineups tab shows Hebrew
    team names (the detail header already does; this kept the tab in English)."""
    lu = (result or {}).get("lineups")
    if isinstance(lu, dict):
        for side in ("home", "away"):
            s = lu.get(side)
            if isinstance(s, dict):
                he = team_names_he.hebrew_name(s.get("team_name") or s.get("name"))
                if he:
                    s["team_name_he"] = he
    return result


@router.get("/soccer/match/{canonical_id}/lineups")
def soccer_match_lineups(canonical_id: str):
    """Confirmed / predicted lineups for a soccer match. Supports BSD- and
    365scores-sourced ids; unknown sources return lineup_status=unavailable."""
    import soccer_source as _ss
    canonical_id = _ss.resolve_fabricated_id(canonical_id)
    if canonical_id.startswith("bsd-"):
        try:
            event_id = int(canonical_id[4:])
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid canonical_id format") from None
        import bzzoiro_adapter as _bsd_soccer
        result = _bsd_soccer.event_lineups(event_id)
        if result is None:
            return {"lineup_status": "unavailable", "lineups": None, "event_id": event_id}
        # Merge real post-match player ratings (0–10) keyed by player_id. Only
        # finished/live matches have them; upcoming matches return an empty list.
        ratings: dict[int, float] = {}
        try:
            ps = _bsd_soccer.event_player_stats(event_id) or {}
            for r in (ps.get("player_stats") or []):
                pid = r.get("player_id")
                rat = r.get("rating")
                if pid is not None and rat is not None:
                    ratings[int(pid)] = float(rat)
        except Exception as exc:
            log.warning("player-stats merge failed for %s: %s", event_id, exc)
        return _stamp_lineup_he(_normalize_lineups(result, ratings))

    if canonical_id.startswith("s365-"):
        try:
            event_id = int(canonical_id[5:])
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid canonical_id format") from None
        import soccer_source as _ss
        result = _ss.get_365_lineups(event_id)
        if result is None:
            return {"lineup_status": "unavailable", "lineups": None, "event_id": event_id}
        # The 365 normalizer already emits the final per-player shape (name,
        # position, jersey, ai_score = the 365 `ranking`, and the same value as
        # `rating` since 365's ranking IS the post-match player rating). No BSD
        # ratings-merge applies here.
        return _stamp_lineup_he(result)

    return {"lineup_status": "unavailable", "lineups": None, "event_id": None}


def _normalize_lineups(raw: dict, ratings: dict[int, float] | None = None) -> dict:
    """Attach a real post-match `rating` (0–10) to each lineup player when it's
    available (from event player-stats, keyed by player_id), plus keep the
    `ai_score` pre-match prediction and a `photo_url`.
    """
    ratings = ratings or {}

    def _fix_players(players: list) -> list:
        out = []
        for p in (players or []):
            score = (p.get("ai_score") or p.get("score")
                     or p.get("performance_score") or p.get("match_rating"))
            try:
                score = float(score) if score is not None else None
            except (TypeError, ValueError):
                score = None
            pid = p.get("id") or p.get("player_id")
            rating = None
            try:
                if pid is not None:
                    rating = ratings.get(int(pid))
            except (TypeError, ValueError):
                rating = None
            photo = p.get("photo_url") or (
                f"https://sports.bzzoiro.com/img/player/{pid}/" if pid else None
            )
            out.append({**p, "ai_score": score, "rating": rating, "photo_url": photo})
        return out

    def _fix_side(side: dict) -> dict:
        if not isinstance(side, dict):
            return side
        return {
            **side,
            "players":     _fix_players(side.get("players", [])),
            "substitutes": _fix_players(side.get("substitutes", [])),
        }

    lineups = raw.get("lineups") or {}
    if isinstance(lineups, dict) and ("home" in lineups or "away" in lineups):
        raw = {
            **raw,
            "lineups": {
                **lineups,
                "home": _fix_side(lineups.get("home", {})),
                "away": _fix_side(lineups.get("away", {})),
            }
        }
    return raw


@router.get("/soccer/league/{slug}/standings")
def soccer_league_standings(slug: str):
    """Current league table for a soccer league slug (e.g. premier_league)."""
    from score365_soccer_adapter import BSD_COMPETITION_IDS
    league_id = BSD_COMPETITION_IDS.get(slug)
    if league_id is not None:
        import bzzoiro_adapter as _bsd_soccer
        try:
            raw = _bsd_soccer.league_standings(league_id)
        except Exception as exc:
            log.warning("soccer standings error for %s: %s", slug, exc)
            raise HTTPException(status_code=503, detail="Standings temporarily unavailable") from exc
        if raw is None:
            raise HTTPException(status_code=503, detail="Standings temporarily unavailable")
        return _normalize_soccer_standings(raw, league_id)

    # 365-primary leagues (euros, ligat_haal) have no BSD competition id — serve
    # the table from 365scores. Group-based competitions (Euros groups, the
    # Israeli Championship/Relegation split) come back as a `groups[]` array.
    from score365_soccer_adapter import COMPETITION_IDS, soccer_league_standings_table
    comp_id = COMPETITION_IDS.get(slug)
    if comp_id is not None:
        try:
            result = soccer_league_standings_table(comp_id)
        except Exception as exc:
            log.warning("365 soccer standings error for %s: %s", slug, exc)
            raise HTTPException(status_code=503, detail="Standings temporarily unavailable") from exc
        if result is not None:
            return result
    raise HTTPException(status_code=404, detail=f"No standings for league '{slug}'")


def _normalize_soccer_standings(raw: dict, league_id: int) -> dict:
    season_raw = raw.get("season") or {}

    def _norm_rows(rows: list) -> list:
        out = []
        for row in rows or []:
            team = row.get("team") if isinstance(row.get("team"), dict) else {}
            tid  = team.get("id") or row.get("team_id") or row.get("id") or 0
            name = team.get("name") or row.get("team_name") or ""
            gf   = _i(row, "goals_for",      "gf", "scored",   "goals_scored")
            ga   = _i(row, "goals_against",  "ga", "conceded", "goals_conceded")
            gd   = _i(row, "goal_difference", "gd") or (gf - ga)
            name_he = team_names_he.hebrew_name(name)
            entry = {
                "position":   _i(row, "position", "rank"),
                "team_id":    tid,
                "team_name":  name,
                "team_crest": f"https://sports.bzzoiro.com/img/team/{tid}/" if tid else None,
                "played":     _i(row, "played", "matches", "games_played"),
                "won":        _i(row, "won",   "wins",   "w"),
                "drawn":      _i(row, "drawn", "draws",  "d"),
                "lost":       _i(row, "lost",  "losses", "l"),
                "gf": gf, "ga": ga, "gd": gd,
                "pts":        _i(row, "points", "pts"),
                "form":       row.get("form"),
                "live":       row.get("live"),
            }
            if name_he:
                entry["team_name_he"] = name_he
            out.append(entry)
        return out

    out = {
        "league_id": league_id,
        "season":    {"id": season_raw.get("id") or 0, "name": season_raw.get("name") or ""},
        "grouped":   bool(raw.get("grouped", False)),
        "standings": [],
        "groups":    [],
    }
    # Grouped competitions (World Championship, Euros, …) come back as
    # `{"groups": {"Group A": [rows], ...}}` — emit a groups array so the client
    # can render one mini-table per group instead of a single flat list.
    groups_raw = raw.get("groups")
    if isinstance(groups_raw, dict) and groups_raw:
        out["grouped"] = True
        out["groups"] = [{"name": gname, "standings": _norm_rows(grows)}
                         for gname, grows in groups_raw.items()]
    else:
        out["standings"] = _norm_rows(
            raw.get("standings") or raw.get("table") or raw.get("rows") or [])
    return out


def _i(d: dict, *keys: str) -> int:
    for k in keys:
        v = d.get(k)
        if v is not None:
            try: return int(v)
            except (TypeError, ValueError): pass
    return 0


@router.get("/soccer/live")
def soccer_live(leagues: str | None = None):
    """All currently-live soccer matches across requested leagues
    (comma-separated slugs). Defaults to all 10 tracked competitions.
    """
    import soccer_source as _ss
    league_slugs = leagues.split(",") if leagues else None
    return {"matches": _ss.get_live_matches(league_slugs)}


def _stamp_player_he(p: dict | None) -> dict | None:
    """Stamp Hebrew names for a player's club + national team (the player name
    itself stays Latin — sources carry no Hebrew player names)."""
    if isinstance(p, dict):
        for src, dst in (("team_name", "team_name_he"),
                         ("national_team_name", "national_team_name_he")):
            he = team_names_he.hebrew_name(p.get(src))
            if he:
                p[dst] = he
    return p


@router.get("/soccer/player/{player_id}")
def soccer_player(player_id: str, source: str = ""):
    """Normalized football player detail (bio + latest-season summary), with
    the player's current club and national team (ids + names) so the client
    can link to both.

    `source` disambiguates the id space: BSD player ids and 365 athlete ids
    overlap numerically (e.g. 13557 is a different player in each), so a caller
    that knows the match source ("s365"/"bsd") should pass it. Without it we try
    BSD then fall back to 365 — fine for non-colliding ids, but the explicit hint
    is what makes a 365-sourced match's scorer resolve to the RIGHT player."""
    import bzzoiro_adapter as bz
    import player_source as ps
    import soccer_source as ss
    if source == "s365":
        s365 = ss.s365_soccer_player(player_id)
        if s365:
            return _stamp_player_he(s365)
        raise HTTPException(status_code=404, detail="player not found")
    detail = bz.player_detail(player_id)
    if not detail:
        # Not a BSD id — a 365-sourced match's scorer (e.g. friendlies). Resolve
        # the 365 athlete so the incident tap still opens a player page.
        s365 = ss.s365_soccer_player(player_id)
        if s365:
            return _stamp_player_he(s365)
        raise HTTPException(status_code=404, detail="player not found")
    career = bz.player_career(player_id)
    club_id = detail.get("current_team_id")
    team_name = (bz.team(club_id) or {}).get("name") if club_id else None
    nat_id = detail.get("national_team_id")
    nat_name = (bz.team(nat_id) or {}).get("name") if nat_id else None
    return _stamp_player_he(ps.normalize_soccer_detail(
        detail, career, player_id=player_id, team_name=team_name,
        current_team_id=club_id,
        national_team_id=nat_id, national_team_name=nat_name))


@router.get("/soccer/player/{player_id}/stats")
def soccer_player_stats(player_id: str, limit: int = 10):
    """Recent football matches: minutes, goals, assists, rating, opponent."""
    import bzzoiro_adapter as bz
    import player_source as ps
    rows = bz.player_match_stats(player_id, limit=limit)
    events: dict = {}
    for s in rows:
        eid = s.get("event_id")
        if eid and eid not in events:
            ev = bz.event(eid)
            if ev:
                events[eid] = ev
    games = ps.normalize_soccer_stats({"results": rows}, events, limit=limit)
    for g in (games or []):
        if isinstance(g, dict):
            he = team_names_he.hebrew_name(g.get("opponent") or g.get("opponent_name"))
            if he:
                g["opponent_he"] = he
    return {"games": games}
