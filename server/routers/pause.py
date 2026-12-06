"""Pause / resume favorite players and teams."""
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

import db
from db import FavoritePlayerDB, FavoriteTeamDB


router = APIRouter()


# ── Pause / resume favorite players and teams ─────────────────────────────────

class PauseRequest(BaseModel):
    user_token: str
    paused: bool

@router.post("/settings/players/{player_id}/pause")
def pause_player(player_id: str, req: PauseRequest):
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")
    with Session(db.engine) as session:
        row = session.query(FavoritePlayerDB).filter_by(
            user_token=req.user_token, target_id=player_id
        ).first()
        if row is None:
            raise HTTPException(status_code=404, detail="Favorite player not found.")
        row.paused = req.paused
        session.commit()
    return {"paused": req.paused, "player_id": player_id}

@router.post("/settings/teams/{team_id}/pause")
def pause_team(team_id: str, req: PauseRequest):
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")
    with Session(db.engine) as session:
        row = session.query(FavoriteTeamDB).filter_by(
            user_token=req.user_token, team_id=team_id
        ).first()
        if row is None:
            raise HTTPException(status_code=404, detail="Favorite team not found.")
        row.paused = req.paused
        session.commit()
    return {"paused": req.paused, "team_id": team_id}

@router.post("/settings/favorites/pause-all")
def pause_all_favorites(req: PauseRequest):
    """Pause or resume ALL favorite teams and players for a user at once."""
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")
    with Session(db.engine) as session:
        teams = session.query(FavoriteTeamDB).filter_by(user_token=req.user_token).all()
        for t in teams:
            t.paused = req.paused
        players = session.query(FavoritePlayerDB).filter_by(user_token=req.user_token).all()
        for p in players:
            p.paused = req.paused
        session.commit()
    return {"paused": req.paused, "teams": len(teams), "players": len(players)}
