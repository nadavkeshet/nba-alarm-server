"""Basketball detail: game, box score, summary, players, team games,
standings, and the roster cache."""
import logging
import threading
from contextlib import nullcontext

from fastapi import APIRouter, HTTPException

from monitor import fetch_game_roster, fetch_game_summary_roster, get_all_teams, update_all_rosters
from routers.feed import _SUMMARY_POOL


log = logging.getLogger("nba_monitor")
router = APIRouter()


@router.get("/basketball/event/{canonical_id}")
def basketball_event_detail(canonical_id: str):
    """Single basketball event with score header + per-period scoring +
    pre-match prediction. BSD-only — 365 fallback IDs return 404."""
    import basketball_source as _bb
    detail = _bb.get_basketball_event_detail(canonical_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="event not found or source has no detail endpoint")
    return detail


@router.get("/basketball/event/{canonical_id}/team-stats")
def basketball_event_team_stats(canonical_id: str):
    """Quarter-by-quarter team stats. BSD-only."""
    import basketball_source as _bb
    stats = _bb.get_basketball_team_stats(canonical_id)
    if stats is None:
        raise HTTPException(status_code=404, detail="team stats unavailable for this source")
    return stats


@router.get("/basketball/event/{canonical_id}/box-score")
def basketball_event_box_score(canonical_id: str):
    """Per-player stats for both teams. BSD-only."""
    import basketball_source as _bb
    box = _bb.get_basketball_box_score(canonical_id)
    if box is None:
        raise HTTPException(status_code=404, detail="box score unavailable for this source")
    return box


@router.get("/basketball/event/{canonical_id}/summary")
def basketball_event_summary(canonical_id: str):
    """Aggregated payload for the iOS BasketballSummaryView.

    Fans out detail + team-stats + box-score in parallel and returns one
    merged object. Mirrors `/soccer/match/{id}` so the iOS layer can fetch
    everything in a single round-trip.
    """
    import basketball_source as _bb

    with nullcontext(_SUMMARY_POOL) as pool:
        f_detail = pool.submit(_bb.get_basketball_event_detail, canonical_id)
        f_stats  = pool.submit(_bb.get_basketball_team_stats, canonical_id)
        f_box    = pool.submit(_bb.get_basketball_box_score, canonical_id)
        # Wrap every result() call so upstream exceptions (auth failures,
        # network timeouts, scraper errors) become clean 404s instead of 500s.
        detail = None
        try:
            detail = f_detail.result()
        except Exception as exc:
            log.warning("basketball detail failed for %s: %s", canonical_id, exc)
        if detail is None:
            raise HTTPException(status_code=404, detail="event not found")
        team_stats = None
        box_score = None
        try:
            team_stats = f_stats.result()
        except Exception as exc:
            log.warning("team-stats failed for %s: %s", canonical_id, exc)
        try:
            box_score = f_box.result()
        except Exception as exc:
            log.warning("box-score failed for %s: %s", canonical_id, exc)

    # Stamp 365scores logo URLs onto the team objects in the detail so
    # the iOS score header pulls from the same source as the schedule
    # rows. BSD's team images are inconsistent (many NBA crests are 3 KB
    # placeholders); 365 has a clean, uniform CDN across all leagues we
    # cover.
    if isinstance(detail, dict):
        import bsd_basketball as _bsd
        import basketball_source as _bb
        slug_by_id = {v: k for k, v in _bsd.BSD_BASKETBALL_LEAGUE_IDS.items()}
        league_id  = (detail.get("league") or {}).get("id")
        slug       = slug_by_id.get(league_id)
        if slug:
            for key in ("home_team", "away_team"):
                team = detail.get(key)
                if isinstance(team, dict):
                    team["logo"] = _bb._basketball_logo_url(
                        slug, team.get("name"), team.get("id")
                    )

    # Normalize BSD player objects to a predictable schema so the mobile
    # app doesn't need to guess BSD's internal field names.
    # Use a shallow copy so we never mutate the object stored in the BSD cache.
    if isinstance(box_score, dict):
        box_score = dict(box_score)
        for side in ("home_box", "away_box"):
            raw_list = box_score.get(side)
            if isinstance(raw_list, list):
                normalized = []
                for player in raw_list:
                    try:
                        normalized.append(_normalize_bsd_player(player))
                    except Exception as exc:
                        log.warning("bsd player normalize error: %s | raw=%s", exc, str(player)[:200])
                        normalized.append(player)
                box_score[side] = normalized

    return {
        "id":         canonical_id,
        "detail":     detail,
        "team_stats": team_stats,
        "box_score":  box_score,
    }


def _normalize_bsd_player(p: dict) -> dict:
    """Map a raw BSD basketball box-score player to a stable schema.

    BSD field names (confirmed from iOS BasketballBoxPlayer CodingKeys):
      name, player_id, jersey_number, position, is_starter, minutes (Double),
      points, rebounds, assists, steals, blocks, turnovers, personal_fouls.
    """
    raw_mins = p.get("minutes") or 0
    try:
        mins_int = int(float(raw_mins))
    except (ValueError, TypeError):
        mins_int = 0

    return {
        "player_id":   str(p.get("player_id") or ""),
        "player_name": p.get("name") or "",
        "jersey":      str(p.get("jersey_number") or ""),
        "position":    str(p.get("position") or ""),
        "starter":     bool(p.get("is_starter")),
        "minutes":     str(mins_int),
        "PTS": p.get("points"),
        "REB": p.get("rebounds"),
        "AST": p.get("assists"),
        "STL": p.get("steals"),
        "BLK": p.get("blocks"),
        "TO":  p.get("turnovers"),
        "PF":  p.get("personal_fouls"),
        # Shooting splits + plus/minus + advanced stats. Both the BSD raw box
        # score and the 365 normalizer (_s365_box_player) emit these exact
        # snake_case keys, so passing them straight through fixes FG / 3P / +/-
        # (which were showing "-") for BOTH sources.
        "field_goals_made":         p.get("field_goals_made"),
        "field_goals_attempted":    p.get("field_goals_attempted"),
        "three_pointers_made":      p.get("three_pointers_made"),
        "three_pointers_attempted": p.get("three_pointers_attempted"),
        "free_throws_made":         p.get("free_throws_made"),
        "free_throws_attempted":    p.get("free_throws_attempted"),
        "plus_minus":               p.get("plus_minus"),
        "offensive_rebounds":       p.get("offensive_rebounds"),
        "defensive_rebounds":       p.get("defensive_rebounds"),
        "field_goal_pct":           p.get("field_goal_pct"),
        "three_point_pct":          p.get("three_point_pct"),
        "true_shooting_pct":        p.get("true_shooting_pct"),
        "effective_fg_pct":         p.get("effective_fg_pct"),
        "usage_pct":                p.get("usage_pct"),
        "rating":                   p.get("rating"),
        # 365 headshot stamped onto the player by get_basketball_box_score —
        # keep it through normalization so the box score shows player photos.
        "photo": p.get("photo"),
    }


@router.get("/basketball/player/{player_id}")
def basketball_player(player_id: str):
    """Normalized basketball player detail (365scores bio). All basketball is
    365-sourced now; 365's API exposes athlete bio but no per-player season
    averages, so only bio fields populate."""
    import basketball_source as bbsrc
    import player_source as ps
    raw = bbsrc.s365_player_detail(player_id)
    if not raw:
        raise HTTPException(status_code=404, detail="player not found")
    detail = ps.normalize_basketball_detail(raw, player_id=player_id)
    # Prefer the 365 athlete headshot over the default (BSD) photo URL.
    if raw.get("photo_365"):
        detail["photo"] = raw["photo_365"]
    return detail


@router.get("/basketball/player/{player_id}/games")
def basketball_player_games(player_id: str, limit: int = 10):
    """Recent basketball box-score lines. 365scores' public API does not expose
    a per-player game log, so this is empty (basketball moved off BSD)."""
    return {"games": []}


@router.get("/basketball/team/{team_id}/games")
def basketball_team_games(team_id: str, league: str = "nba"):
    """Recent + upcoming games for a basketball team in the 365scores rolling window.
    Returns games in normalized event format, sorted by date."""
    from score365_adapter import _fetch_competition_window, _transform_game, COMPETITION_IDS
    comp_id = COMPETITION_IDS.get(league)
    if not comp_id:
        return []
    try:
        raw = _fetch_competition_window(comp_id)
    except Exception as exc:
        log.warning("basketball_team_games fetch failed for team=%s league=%s: %s", team_id, league, exc)
        return []
    results = []
    for g in raw:
        hid = str((g.get("homeCompetitor") or {}).get("id", ""))
        aid = str((g.get("awayCompetitor") or {}).get("id", ""))
        if team_id in (hid, aid):
            results.append(_transform_game(g, league=league))
    results.sort(key=lambda x: x.get("date", ""))
    return results


@router.get("/basketball/league/{slug}/standings")
def basketball_league_standings(slug: str):
    """Current standings for a basketball league slug (e.g. nba, euroleague).
    365scores is the sole basketball source — it covers every league we
    surface (nba, euroleague, eurocup, bcl, winner_league)."""
    import basketball_source as _bb
    s365_result = _bb.get_s365_basketball_standings(slug)
    if s365_result is not None:
        return s365_result
    raise HTTPException(status_code=404, detail=f"No standings available for basketball league '{slug}'")


@router.get("/roster")
def roster(game_id: str):
    return fetch_game_roster(game_id)


@router.get("/game-summary")
def game_summary(gameId: str, date: str | None = None, league: str | None = None):
    roster = fetch_game_summary_roster(gameId, date=date, league=league)

    # Attach live boxscore (player stats) to the response.
    # fetch_player_boxscore is cached 55s so this adds negligible overhead.
    boxscore_data: list[dict] | None = None
    try:
        from score365_adapter import fetch_player_boxscore as _fetch_bs
        raw = _fetch_bs(gameId)
        log.info("game-summary: boxscore for %s: is_truthy=%s", gameId, bool(raw))
        if raw:
            stat_names = ["MIN", "FG", "3PT", "FT", "REB", "AST", "STL", "BLK", "TO", "PF", "PTS", "3PM"]
            boxscore_data = []
            for section in raw.get("boxscore", {}).get("players", []):
                team_id = section.get("team", {}).get("id", "")
                players_out = []
                for ath in section.get("statistics", [{}])[0].get("athletes", []):
                    vals = ath.get("stats", [])
                    stats_dict = dict(zip(stat_names, vals, strict=True)) if len(vals) == len(stat_names) else {}
                    players_out.append({
                        "id":      ath.get("athlete", {}).get("id", ""),
                        "name":    ath.get("athlete", {}).get("displayName", ""),
                        "starter": ath.get("starter", False),
                        "stats":   stats_dict,
                    })
                boxscore_data.append({"team_id": team_id, "players": players_out})
    except Exception as exc:
        log.warning("game-summary: boxscore fetch EXCEPTION for %s: %r", gameId, exc)

    roster["boxscore"] = boxscore_data
    return roster


@router.get("/all-teams-and-players")
def all_teams_and_players():
    return {"teams": get_all_teams()}


@router.get("/refresh-rosters")
def refresh_rosters():
    threading.Thread(target=update_all_rosters, daemon=True).start()
    return {"status": "roster_refresh_started"}
