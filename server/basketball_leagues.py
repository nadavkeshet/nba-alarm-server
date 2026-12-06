"""Basketball league helpers.

Which league a team or a new alarm belongs to, the radar_leagues column's
comma-separated form, team logos, and the canonical-to-365scores game-id
translation the alarm poller needs.
"""
import logging

from monitor import _eastern_today, get_games_for_date


log = logging.getLogger("nba_monitor")


_VALID_LEAGUES = {"nba", "euroleague", "eurocup", "bcl", "winner_league"}


def _league_for_team_id(team_id: str | int | None) -> str | None:
    """
    Best-effort league lookup for a 365scores team id. Tries the in-memory
    roster cache first (always populated for active leagues), then falls back
    to the static team-id maps in score365_adapter. Returns None if the team
    is unknown so callers can decide a sensible default.
    """
    if team_id is None or team_id == "":
        return None
    try:
        tid_int = int(team_id)
    except (TypeError, ValueError):
        return None

    # Roster cache is the freshest source — it tags every team with its league
    # in update_all_rosters().
    try:
        from monitor import _ROSTER_CACHE  # local import to avoid cycles
        cached = _ROSTER_CACHE.get(str(tid_int))
        if cached and cached.get("league"):
            return cached["league"]
    except Exception:
        pass

    # Static fallback for NBA — well-known id range, no HTTP needed.
    from score365_adapter import _365_TEAM_IDS as _NBA_IDS
    if tid_int in _NBA_IDS.values():
        return "nba"

    # Last resort: walk each non-NBA league once. fetch_all_teams uses the
    # 30s _fetch_competition_window cache so this only spends real network
    # the first time it's called per cold start.
    try:
        from score365_adapter import LEAGUES, fetch_all_teams
        for league in LEAGUES:
            if league == "nba":
                continue
            for team in fetch_all_teams(league=league):
                if str(team.get("id", "")) == str(tid_int):
                    return league
    except Exception as exc:
        log.debug("_league_for_team_id walk failed for %s: %s", tid_int, exc)
    return None


def _league_for_alarm(home_team_id: str | None,
                      away_team_id: str | None,
                      provided: str | None) -> str:
    """
    Resolve the league for a new alarm. Priority:
      1. Explicit ?league= from the client (validated)
      2. Roster cache lookup on home_team_id, then away_team_id
      3. Default to 'nba'
    """
    if provided and provided in _VALID_LEAGUES:
        return provided
    for tid in (home_team_id, away_team_id):
        guess = _league_for_team_id(tid)
        if guess in _VALID_LEAGUES:
            return guess
    return "nba"


_365_CDN = "https://imagecache.365scores.com/image/upload/d_Competitors:default1.png/Competitors/"

def _team_logo_for_abbr(abbr: str) -> str:
    """Return the 365scores CDN logo URL for a team abbreviation, or '' if unknown.
    Covers NBA, Euroleague, EuroCup, BCL, and Winner League."""
    if not abbr:
        return ""
    try:
        from score365_adapter import _365_TEAM_IDS, _INTL_TEAM_ID_TO_ABBR
        team_id = _365_TEAM_IDS.get(abbr)
        if team_id:
            return f"{_365_CDN}{team_id}"
        for tid, a in _INTL_TEAM_ID_TO_ABBR.items():
            if a == abbr:
                return f"{_365_CDN}{tid}"
    except Exception:
        pass
    return ""


def _resolve_monitor_game_id(game_id: str, game_name: str, league: str, game_date: str | None = None) -> str:
    """
    Translate a canonical basketball game_id to the bare 365scores numeric ID
    that the alarm poller and boxscore fetcher need.

    The /games endpoint now routes through basketball_source, which returns
    bsd-* or s365-* prefixed IDs.  The _alarm_poller and score365_adapter
    boxscore fetcher both work with bare 365scores numeric IDs, so we resolve
    at alarm-creation time — one cheap cache hit keeps the rest of the system
    unchanged.

      bsd-*   → look up today's 365scores scoreboard by game name
      s365-*  → strip the prefix (already a 365scores ID)
      bare ID → return as-is (legacy path, already correct)

    Falls back to the original game_id on any failure so the alarm is still
    stored (and is dropped by the poller once its game_date has passed).
    """
    if not game_id:
        return game_id

    if game_id.startswith("s365-"):
        return game_id.split("-", 1)[1]

    if not game_id.startswith("bsd-"):
        return game_id  # bare 365scores ID or unknown — leave alone

    # bsd-* → cross-reference via the 365scores scoreboard (cached)
    try:
        target_date = game_date or _eastern_today()
        events = get_games_for_date(target_date, league) or []

        gn = (game_name or "").strip().lower()
        for e in events:
            ev_name = (e.get("name") or "").strip().lower()
            if ev_name == gn:
                eid = str(e.get("id", ""))
                if eid:
                    log.info("resolve game_id: %s → %s  (%s)", game_id, eid, game_name)
                    return eid

        # Looser fallback: match on the short abbreviation-style name (e.g. "BKN @ LAL")
        gn_short = gn.replace(" at ", " @ ")
        for e in events:
            ev_short = (e.get("shortName") or "").strip().lower()
            if ev_short and ev_short == gn_short:
                eid = str(e.get("id", ""))
                if eid:
                    log.info("resolve game_id (short): %s → %s  (%s)", game_id, eid, game_name)
                    return eid

        log.warning(
            "resolve game_id: %s (%s) — no 365scores match in %d %s game(s)",
            game_id, game_name, len(events), league,
        )
    except Exception as exc:
        log.warning("resolve game_id failed for %s: %s", game_id, exc)

    return game_id  # fallback: store the BSD id; the poller drops it once its date passes


def _split_leagues(raw: str | None) -> list[str]:
    """Parse the comma-separated user_preferences.radar_leagues column."""
    if not raw:
        return ["nba"]
    parts = [p.strip() for p in raw.split(",") if p.strip() in _VALID_LEAGUES]
    return parts or ["nba"]


def _join_leagues(leagues: list[str] | None) -> str:
    """Serialize a leagues list to the comma-separated DB form, with validation."""
    if not leagues:
        return "nba"
    cleaned = [l for l in leagues if l in _VALID_LEAGUES]
    return ",".join(cleaned) if cleaned else "nba"
