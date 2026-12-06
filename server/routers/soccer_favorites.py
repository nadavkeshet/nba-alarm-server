"""Soccer favorites: players, teams and competitions the user follows."""
import logging

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

import db
import team_names_he
from db import SoccerFavoriteCompetitionDB, SoccerFavoritePlayerDB, SoccerFavoriteTeamDB
from routers.common import require_token

log = logging.getLogger("nba_monitor")
router = APIRouter()


# ── Soccer Favorites CRUD ────────────────────────────────────────────────────
# Persistent player / team / competition watch lists. Players & teams power
# event-driven alerts (hat-trick, red card, etc.); competitions scope the
# Drama Radar (P3). All endpoints are idempotent — POST upserts by PK.

class SoccerFavoritePlayerRequest(BaseModel):
    user_token: str
    player_id: str
    player_name: str | None = None
    team_id: str | None = None
    # Alt provider ids for this player. The upsert handler reads it; without
    # this field the endpoint 500'd because clients (iOS) don't send it.
    team_ids: list[str] | None = None
    # National-team tracking. Clients may pass either the resolved national-team
    # id (`country_id`) or just the nationality name (`country`); if neither is
    # given the server resolves it from the player's detail. Any of these merges
    # the national team into the tracked id set so e.g. France's games show up.
    country: str | None = None
    country_id: str | None = None
    config: dict | None = None
    alert_type: str = "alarm"
    paused: bool = False


class SoccerFavoriteTeamRequest(BaseModel):
    user_token: str
    team_id: str
    team_name: str | None = None
    competition_id: str | None = None
    team_ids: list[str] = []          # all provider ids for this club (incl. primary)
    competitions: list[str] = []      # all leagues this club plays in
    drama_threshold: float = 7.0
    alert_type: str = "alarm"
    paused: bool = False
    notify_at_kickoff: bool = False
    # Full per-match criteria (drama_radar/late_drama/match_moments/card_penalty/
    # sensation) applied to every one of the team's matches. Optional — absent
    # keeps the legacy drama_threshold + notify_at_kickoff behavior.
    config: dict | None = None


class SoccerFavoriteCompetitionRequest(BaseModel):
    user_token: str
    competition_id: str
    drama_threshold: float = 7.0
    alert_type: str = "silent"
    notify_at_kickoff: bool = False
    config: dict | None = None


# ─── Players ────────────────────────────────────────────────────────────────

@router.post("/soccer/favorites/players")
def soccer_fav_player_upsert(req: SoccerFavoritePlayerRequest):
    require_token(req.user_token)
    with Session(db.engine) as session:
        row = session.get(SoccerFavoritePlayerDB, (req.user_token, req.player_id))
        if row is None:
            row = SoccerFavoritePlayerDB(
                user_token=req.user_token,
                player_id=req.player_id,
            )
            session.add(row)
        row.player_name = req.player_name
        alt_ids = [tid for tid in dict.fromkeys(req.team_ids or []) if tid and tid != req.team_id]
        # Resolve the player's NATIONAL TEAM and track it alongside the club, so
        # the favorites feed surfaces e.g. France's games for Mbappé. Entirely
        # best-effort: a missing/unknown nationality just means no national team
        # is added — it must never block favoriting.
        nat_id = _resolve_national_team_id(req)
        if nat_id and nat_id != req.team_id and nat_id not in alt_ids:
            alt_ids.append(nat_id)
        row.team_id     = req.team_id
        row.alt_team_ids = ",".join(alt_ids) or None
        row.config      = req.config or {}
        row.alert_type  = req.alert_type
        row.paused      = req.paused
        session.commit()
    return {"status": "ok", "player_id": req.player_id}


def _resolve_national_team_for_player(
    player_id: str,
    *,
    country: str | None = None,
    country_id: str | None = None,
) -> str | None:
    """National-team id for a player. Resolution order: a client-supplied
    `country_id`, then BSD's direct `national_team_id` from player detail, then
    a nationality-name lookup (using `country` if supplied, else the player's
    nationality). Returns None on anything unexpected — callers treat that as
    "no national team to track", never as an error."""
    try:
        import national_team as nt
        if country_id:
            return str(country_id)
        import bzzoiro_adapter as bz
        detail = bz.player_detail(player_id) or {}
        # BSD's direct national_team_id is the most reliable signal — prefer it.
        direct = detail.get("national_team_id")
        if direct is not None:
            return str(direct)
        # Fall back to a nationality-name lookup: covers players BSD leaves
        # national_team_id null but whose nation is in a current competition.
        return nt.national_team_id(country or detail.get("nationality"))
    except Exception as exc:
        log.warning("soccer fav player: national-team resolve failed (%s): %s",
                    player_id, exc)
        return None


def _resolve_national_team_id(req: "SoccerFavoritePlayerRequest") -> str | None:
    """National-team id for a favorite-player upsert request."""
    return _resolve_national_team_for_player(
        req.player_id, country=req.country, country_id=req.country_id)


@router.delete("/soccer/favorites/players/{player_id}")
def soccer_fav_player_delete(player_id: str, user_token: str = ""):
    require_token(user_token)
    with Session(db.engine) as session:
        row = session.get(SoccerFavoritePlayerDB, (user_token, player_id))
        if row is None:
            raise HTTPException(status_code=404, detail="favorite player not found.")
        session.delete(row)
        session.commit()
    return {"status": "deleted", "player_id": player_id}


@router.get("/soccer/favorites/players")
def soccer_fav_players_list(user_token: str = ""):
    require_token(user_token)
    with Session(db.engine) as session:
        rows = session.query(SoccerFavoritePlayerDB).filter(
            SoccerFavoritePlayerDB.user_token == user_token,
        ).order_by(SoccerFavoritePlayerDB.created_at.desc()).all()
        # Self-heal: favorites saved before national-team resolution worked (or
        # before a player's nationality was resolvable) carry only the club id.
        # Backfill the national team for any row with no alternate ids yet so the
        # feed starts surfacing e.g. France's games for an already-favorited
        # Mbappé without the user re-adding. Best-effort; never break listing.
        _changed = False
        for r in rows:
            if getattr(r, "alt_team_ids", None):
                continue
            nat_id = _resolve_national_team_for_player(r.player_id)
            if nat_id and nat_id != r.team_id:
                r.alt_team_ids = nat_id
                _changed = True
        if _changed:
            try:
                session.commit()
            except Exception as exc:
                log.warning("fav players national-team backfill commit failed: %s", exc)
                session.rollback()
        out = [{
            "player_id":   r.player_id,
            "player_name": r.player_name,
            "team_id":     r.team_id,
            "team_ids":    ([r.team_id] if r.team_id else []) + (r.alt_team_ids.split(",") if getattr(r, "alt_team_ids", None) else []),
            "config":      r.config or {},
            "alert_type":  r.alert_type,
            "paused":      r.paused,
            "created_at":  r.created_at.isoformat() if r.created_at else None,
        } for r in rows]
    return {"players": out}


# ─── Teams ──────────────────────────────────────────────────────────────────

@router.post("/soccer/favorites/teams")
def soccer_fav_team_upsert(req: SoccerFavoriteTeamRequest):
    require_token(req.user_token)
    alt_ids = [tid for tid in dict.fromkeys(req.team_ids) if tid and tid != req.team_id]
    comps   = [c for c in dict.fromkeys(req.competitions) if c]
    if not comps and req.competition_id:
        comps = [req.competition_id]
    with Session(db.engine) as session:
        row = session.get(SoccerFavoriteTeamDB, (req.user_token, req.team_id))
        if row is None:
            row = SoccerFavoriteTeamDB(
                user_token=req.user_token,
                team_id=req.team_id,
            )
            session.add(row)
        row.team_name         = req.team_name
        row.competition_id    = req.competition_id
        row.alt_team_ids      = ",".join(alt_ids) or None
        row.competitions      = ",".join(comps) or None
        row.drama_threshold   = req.drama_threshold
        row.alert_type        = req.alert_type
        row.paused            = req.paused
        row.notify_at_kickoff = req.notify_at_kickoff
        row.config            = req.config
        session.commit()
    return {"status": "ok", "team_id": req.team_id}


@router.delete("/soccer/favorites/teams/{team_id}")
def soccer_fav_team_delete(team_id: str, user_token: str = ""):
    require_token(user_token)
    with Session(db.engine) as session:
        row = session.get(SoccerFavoriteTeamDB, (user_token, team_id))
        if row is None:
            raise HTTPException(status_code=404, detail="favorite team not found.")
        session.delete(row)
        session.commit()
    return {"status": "deleted", "team_id": team_id}


@router.get("/soccer/favorites/teams")
def soccer_fav_teams_list(user_token: str = ""):
    require_token(user_token)
    with Session(db.engine) as session:
        rows = session.query(SoccerFavoriteTeamDB).filter(
            SoccerFavoriteTeamDB.user_token == user_token,
        ).order_by(SoccerFavoriteTeamDB.created_at.desc()).all()
        out = []
        for r in rows:
            alt_ids = [t for t in (r.alt_team_ids or "").split(",") if t]
            comps   = [c for c in (r.competitions or "").split(",") if c]
            if not comps and r.competition_id:
                comps = [r.competition_id]
            out.append(team_names_he.with_team_name_he({
                "team_id":           r.team_id,
                "team_ids":          [r.team_id] + alt_ids,
                "team_name":         r.team_name,
                "competition_id":    r.competition_id,
                "competitions":      comps,
                "drama_threshold":   r.drama_threshold,
                "alert_type":        r.alert_type,
                "paused":            r.paused,
                "notify_at_kickoff": r.notify_at_kickoff,
                "config":            r.config,
                "created_at":        r.created_at.isoformat() if r.created_at else None,
            }))
    return {"teams": out}


# ─── Competitions ───────────────────────────────────────────────────────────

@router.post("/soccer/favorites/competitions")
def soccer_fav_competition_upsert(req: SoccerFavoriteCompetitionRequest):
    require_token(req.user_token)
    with Session(db.engine) as session:
        row = session.get(SoccerFavoriteCompetitionDB, (req.user_token, req.competition_id))
        if row is None:
            row = SoccerFavoriteCompetitionDB(
                user_token=req.user_token,
                competition_id=req.competition_id,
            )
            session.add(row)
        row.drama_threshold   = req.drama_threshold
        row.alert_type        = req.alert_type
        row.notify_at_kickoff = req.notify_at_kickoff
        row.paused            = False
        row.config            = req.config
        session.commit()
    return {"status": "ok", "competition_id": req.competition_id}


@router.delete("/soccer/favorites/competitions/{competition_id}")
def soccer_fav_competition_delete(competition_id: str, user_token: str = ""):
    require_token(user_token)
    with Session(db.engine) as session:
        row = session.get(SoccerFavoriteCompetitionDB, (user_token, competition_id))
        if row is None:
            raise HTTPException(status_code=404, detail="favorite competition not found.")
        session.delete(row)
        session.commit()
    return {"status": "deleted", "competition_id": competition_id}


@router.get("/soccer/favorites/competitions")
def soccer_fav_competitions_list(user_token: str = ""):
    require_token(user_token)
    with Session(db.engine) as session:
        rows = session.query(SoccerFavoriteCompetitionDB).filter(
            SoccerFavoriteCompetitionDB.user_token == user_token,
        ).order_by(SoccerFavoriteCompetitionDB.created_at.desc()).all()
        out = [{
            "competition_id":    r.competition_id,
            "drama_threshold":   r.drama_threshold,
            "alert_type":        getattr(r, "alert_type", None) or "silent",
            "notify_at_kickoff": bool(getattr(r, "notify_at_kickoff", False)),
            "paused":            bool(getattr(r, "paused", False)),
            "config":            getattr(r, "config", None),
            "created_at":        r.created_at.isoformat() if r.created_at else None,
        } for r in rows]
    return {"competitions": out}


# ─── Combined fetch (one round-trip from iOS) ───────────────────────────────

@router.get("/soccer/favorites")
def soccer_favorites_all(user_token: str = ""):
    require_token(user_token)
    return {
        "players":      soccer_fav_players_list(user_token=user_token)["players"],
        "teams":        soccer_fav_teams_list(user_token=user_token)["teams"],
        "competitions": soccer_fav_competitions_list(user_token=user_token)["competitions"],
    }
