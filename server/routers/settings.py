"""User settings: the basketball radar, favorite teams and players, followed
leagues, historical mode, and push-token registration."""
import logging
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

import db
from db import (
    FavoriteLeagueDB,
    FavoritePlayerDB,
    FavoriteTeamDB,
    SoccerHistoricPrefDB,
    UserPreferenceDB,
)
import team_names_he
from basketball_leagues import _VALID_LEAGUES, _join_leagues, _split_leagues
from monitor import _ensure_radar_running, get_radar_status
from store import _migrate_token


log = logging.getLogger("nba_monitor")
router = APIRouter()


# ── Background Radar ───────────────────────────────────────────────────────────

class RadarRequest(BaseModel):
    push_token: str
    sound_channel: str = "classic_alarm"


@router.post("/start-radar")
def start_radar(req: RadarRequest):
    _ensure_radar_running()
    return {"status": "radar_started"}


@router.get("/radar-status")
def radar_status():
    return {"running": get_radar_status()}


# ── Settings ───────────────────────────────────────────────────────────────────

_SETTINGS_DEFAULTS = {
    "GlobalGameRadar": {"enabled": False, "max_diff": 5, "start_quarter": 4, "alert_type": "silent"},
    "FavoriteTeams":   [],
    "FavoriteLeagues": [],
    "FavoritePlayers": {},
    "HistoricalMode":  {
        "enabled": False,
        "alert_type": "silent",
        "categories": {"scoring_40_half": False, "threes_11": False, "quad_double_threat": False},
    },
}


@router.get("/settings")
def get_settings(user_token: str = ""):
    if db.engine is None or not user_token:
        return dict(_SETTINGS_DEFAULTS)
    try:
        with Session(db.engine) as session:
            players = session.query(FavoritePlayerDB).filter_by(user_token=user_token).all()
            teams   = session.query(FavoriteTeamDB).filter_by(user_token=user_token).all()
            leagues = session.query(FavoriteLeagueDB).filter_by(user_token=user_token).all()
            pref    = session.get(UserPreferenceDB, user_token)

            fav_players = {
                p.target_id: {
                    "name":          p.target_name or "",
                    "team_id":       p.team_id,
                    "team_ids":      ([p.team_id] if p.team_id else []) + (p.alt_team_ids.split(",") if getattr(p, "alt_team_ids", None) else []),
                    "league":        (p.league or "nba"),
                    "total_pts":     p.total_pts,
                    "early_pts_q":   p.early_pts_q,
                    "early_pts":     p.early_pts,
                    "td_watch":       bool(p.td_watch),
                    "alert_type":     p.alert_type or "silent",
                    "broadcast_only": getattr(p, 'broadcast_only', False),
                    "paused":         getattr(p, 'paused', False),
                    "skip_euroleague_evening": getattr(p, 'skip_euroleague_evening', False),
                }
                for p in players
            }
            fav_teams = [
                team_names_he.with_team_name_he({
                    "team_id":        t.team_id,
                    "team_name":      t.team_name or "",
                    "league":         (t.league or "nba"),
                    "max_diff":       t.score_gap or 5,
                    "start_quarter":  t.start_quarter or 4,
                    "alert_type":     t.alert_type or "silent",
                    "broadcast_only":  getattr(t, 'broadcast_only', False),
                    "notify_at_start": getattr(t, 'notify_at_start', False),
                    "paused":          getattr(t, 'paused', False),
                    "skip_euroleague_evening": getattr(t, 'skip_euroleague_evening', False),
                    "team_ids":        (t.alt_team_ids.split(",") if t.alt_team_ids else [t.team_id]),
                })
                for t in teams
            ]
            fav_leagues = [
                {
                    "league":          lg.league,
                    "max_diff":        lg.score_gap or 5,
                    "start_quarter":   lg.start_quarter or 4,
                    "alert_type":      lg.alert_type or "silent",
                    "notify_at_start": getattr(lg, 'notify_at_start', False),
                    "paused":          getattr(lg, 'paused', False),
                }
                for lg in leagues
            ]
            radar_cfg = _SETTINGS_DEFAULTS["GlobalGameRadar"].copy()
            radar_cfg["leagues"] = ["nba"]
            hist_cfg  = {
                "enabled": False, "alert_type": "silent",
                "categories": {"scoring_40_half": False, "threes_11": False, "quad_double_threat": False},
            }
            if pref:
                radar_cfg = {
                    "enabled":       pref.radar_enabled,
                    "max_diff":      pref.radar_gap,
                    "start_quarter": pref.radar_start_q,
                    "alert_type":    pref.alert_type,
                    "leagues":       _split_leagues(pref.radar_leagues),
                }
                hist_cfg = {
                    "enabled":    pref.historical_mode_enabled,
                    "alert_type": pref.hist_alert_type,
                    "categories": {
                        "scoring_40_half":    pref.hist_scoring_40_half,
                        "threes_11":          pref.hist_threes_11,
                        "quad_double_threat": pref.hist_quad_double,
                    },
                }
            soc_hist_cfg = {"enabled": False, "alert_type": "silent", "categories": {}}
            sh = session.get(SoccerHistoricPrefDB, user_token)
            if sh:
                soc_hist_cfg = {
                    "enabled":    sh.enabled,
                    "alert_type": sh.alert_type,
                    "categories": sh.categories or {},
                }
        return {
            "FavoritePlayers": fav_players,
            "FavoriteTeams":   fav_teams,
            "FavoriteLeagues": fav_leagues,
            "GlobalGameRadar": radar_cfg,
            "HistoricalMode":  hist_cfg,
            "soccer_historic": soc_hist_cfg,
        }
    except Exception as exc:
        log.error("DB: /settings read error – %s", exc)
        return dict(_SETTINGS_DEFAULTS)


class GlobalRadarSettings(BaseModel):
    user_token:    str = ""
    enabled:       bool
    max_diff:      int = 5
    start_quarter: int = 4
    alert_type:    str = "silent"
    leagues:       list[str] | None = None


@router.post("/settings/global-radar")
def update_global_radar(req: GlobalRadarSettings):
    leagues_str = _join_leagues(req.leagues)
    if db.engine is not None and req.user_token:
        try:
            with Session(db.engine) as session:
                pref = session.get(UserPreferenceDB, req.user_token)
                if pref:
                    pref.radar_enabled = req.enabled
                    pref.radar_gap     = req.max_diff
                    pref.radar_start_q = req.start_quarter
                    pref.alert_type    = req.alert_type
                    pref.radar_leagues = leagues_str
                else:
                    session.add(UserPreferenceDB(
                        user_token=req.user_token,
                        radar_enabled=req.enabled, radar_gap=req.max_diff,
                        radar_start_q=req.start_quarter, alert_type=req.alert_type,
                        radar_leagues=leagues_str,
                    ))
                session.commit()
        except Exception as exc:
            log.error("DB: update_global_radar failed – %s", exc)
    if req.enabled:
        _ensure_radar_running()
    return {"status": "updated", "GlobalGameRadar": {
        "enabled": req.enabled, "max_diff": req.max_diff,
        "start_quarter": req.start_quarter, "alert_type": req.alert_type,
        "leagues": _split_leagues(leagues_str),
    }}


class FavoriteTeam(BaseModel):
    user_token:      str = ""
    team_id:         str
    team_name:       str
    league:          str = "nba"
    max_diff:        int = 5
    start_quarter:   int = 4
    alert_type:      str = "silent"
    broadcast_only:  bool = False
    free_only:       bool = False
    notify_at_start: bool = False
    skip_euroleague_evening: bool = False
    team_ids:        list[str] = []


@router.post("/settings/teams")
def upsert_team(req: FavoriteTeam):
    league = req.league if req.league in _VALID_LEAGUES else "nba"
    if db.engine is not None and req.user_token:
        try:
            with Session(db.engine) as session:
                existing = session.query(FavoriteTeamDB).filter_by(
                    user_token=req.user_token, team_id=req.team_id
                ).first()
                team_ids = req.team_ids or []
                alt_team_ids_val = ",".join(str(i) for i in team_ids) if team_ids else None
                if existing:
                    existing.team_name      = req.team_name
                    existing.league         = league
                    existing.score_gap      = req.max_diff
                    existing.start_quarter  = req.start_quarter
                    existing.alert_type     = req.alert_type
                    existing.broadcast_only  = getattr(req, 'broadcast_only', False)
                    existing.notify_at_start = getattr(req, 'notify_at_start', False)
                    existing.skip_euroleague_evening = getattr(req, 'skip_euroleague_evening', False)
                    existing.alt_team_ids   = alt_team_ids_val
                else:
                    session.add(FavoriteTeamDB(
                        user_token=req.user_token, team_id=req.team_id,
                        team_name=req.team_name, league=league,
                        score_gap=req.max_diff,
                        start_quarter=req.start_quarter, alert_type=req.alert_type,
                        broadcast_only=getattr(req, 'broadcast_only', False),
                        notify_at_start=getattr(req, 'notify_at_start', False),
                        skip_euroleague_evening=getattr(req, 'skip_euroleague_evening', False),
                        alt_team_ids=alt_team_ids_val,
                    ))
                session.commit()
        except Exception as exc:
            log.error("DB: upsert_team failed – %s", exc)
    _ensure_radar_running()
    return {"status": "updated"}


@router.delete("/settings/teams/{team_id}")
def remove_team(team_id: str, user_token: str = ""):
    if db.engine is not None and user_token:
        try:
            with Session(db.engine) as session:
                row = session.query(FavoriteTeamDB).filter_by(
                    user_token=user_token, team_id=team_id
                ).first()
                if row:
                    session.delete(row)
                    session.commit()
        except Exception as exc:
            log.error("DB: remove_team failed – %s", exc)
    return {"status": "removed"}


class FavoriteLeague(BaseModel):
    """Follow a basketball league — same criteria shape as FavoriteTeam, applied
    to every game in the league."""
    user_token:      str = ""
    league:          str
    max_diff:        int = 5
    start_quarter:   int = 4
    alert_type:      str = "silent"
    notify_at_start: bool = False


@router.post("/settings/leagues")
def upsert_league(req: FavoriteLeague):
    league = req.league if req.league in _VALID_LEAGUES else None
    if league is None:
        raise HTTPException(status_code=400, detail=f"unknown basketball league '{req.league}'")
    if db.engine is not None and req.user_token:
        try:
            with Session(db.engine) as session:
                existing = session.query(FavoriteLeagueDB).filter_by(
                    user_token=req.user_token, league=league
                ).first()
                if existing:
                    existing.score_gap       = req.max_diff
                    existing.start_quarter   = req.start_quarter
                    existing.alert_type      = req.alert_type
                    existing.notify_at_start = req.notify_at_start
                    existing.paused          = False
                else:
                    session.add(FavoriteLeagueDB(
                        user_token=req.user_token, league=league,
                        score_gap=req.max_diff, start_quarter=req.start_quarter,
                        alert_type=req.alert_type, notify_at_start=req.notify_at_start,
                    ))
                session.commit()
        except Exception as exc:
            log.error("DB: upsert_league failed – %s", exc)
    _ensure_radar_running()
    return {"status": "updated"}


@router.delete("/settings/leagues/{league}")
def remove_league(league: str, user_token: str = ""):
    if db.engine is not None and user_token:
        try:
            with Session(db.engine) as session:
                row = session.query(FavoriteLeagueDB).filter_by(
                    user_token=user_token, league=league
                ).first()
                if row:
                    session.delete(row)
                    session.commit()
        except Exception as exc:
            log.error("DB: remove_league failed – %s", exc)
    return {"status": "removed"}


class FavoritePlayer(BaseModel):
    user_token:     str = ""
    player_id:      str
    name:           str
    team_id:        str | None  = None
    team_ids:       list[str] = []
    league:         str = "nba"
    total_pts:      int | None  = None
    early_pts_q:    int | None  = None
    early_pts:      int | None  = None
    td_watch:       bool           = False
    alert_type:     str            = "silent"
    broadcast_only: bool           = False
    skip_euroleague_evening: bool  = False


@router.post("/settings/players")
def upsert_player(req: FavoritePlayer):
    league = req.league if req.league in _VALID_LEAGUES else "nba"
    if db.engine is not None and req.user_token:
        try:
            with Session(db.engine) as session:
                existing = session.query(FavoritePlayerDB).filter_by(
                    user_token=req.user_token, target_id=req.player_id
                ).first()
                if existing:
                    alt_ids = [tid for tid in dict.fromkeys(req.team_ids) if tid and tid != req.team_id]
                    existing.target_name    = req.name
                    existing.team_id        = req.team_id
                    existing.alt_team_ids   = ",".join(alt_ids) or None
                    existing.league         = league
                    existing.total_pts      = req.total_pts
                    existing.early_pts_q    = req.early_pts_q
                    existing.early_pts      = req.early_pts
                    existing.td_watch       = req.td_watch
                    existing.alert_type     = req.alert_type
                    existing.broadcast_only = req.broadcast_only
                    existing.skip_euroleague_evening = req.skip_euroleague_evening
                else:
                    alt_ids = [tid for tid in dict.fromkeys(req.team_ids) if tid and tid != req.team_id]
                    session.add(FavoritePlayerDB(
                        user_token=req.user_token, target_id=req.player_id,
                        target_name=req.name, team_id=req.team_id,
                        alt_team_ids=",".join(alt_ids) or None, league=league,
                        total_pts=req.total_pts,
                        early_pts_q=req.early_pts_q, early_pts=req.early_pts,
                        td_watch=req.td_watch, alert_type=req.alert_type,
                        broadcast_only=req.broadcast_only,
                        skip_euroleague_evening=req.skip_euroleague_evening,
                    ))
                session.commit()
        except Exception as exc:
            log.error("DB: upsert_player failed – %s", exc)
    _ensure_radar_running()
    return {"status": "updated"}


@router.delete("/settings/players/{player_id}")
def remove_player(player_id: str, user_token: str = ""):
    if db.engine is not None and user_token:
        try:
            with Session(db.engine) as session:
                row = session.query(FavoritePlayerDB).filter_by(
                    user_token=user_token, target_id=player_id
                ).first()
                if row:
                    session.delete(row)
                    session.commit()
        except Exception as exc:
            log.error("DB: remove_player failed – %s", exc)
    return {"status": "removed"}


class HistoricalCategories(BaseModel):
    scoring_40_half:    bool = False
    threes_11:          bool = False
    quad_double_threat: bool = False


class HistoricalSettings(BaseModel):
    user_token:  str = ""
    enabled:     bool
    categories:  HistoricalCategories = HistoricalCategories()
    alert_type:  str                  = "silent"


@router.post("/settings/historical")
def update_historical(req: HistoricalSettings):
    if db.engine is not None and req.user_token:
        try:
            with Session(db.engine) as session:
                pref = session.get(UserPreferenceDB, req.user_token)
                if pref:
                    pref.historical_mode_enabled = req.enabled
                    pref.hist_scoring_40_half    = req.categories.scoring_40_half
                    pref.hist_threes_11          = req.categories.threes_11
                    pref.hist_quad_double        = req.categories.quad_double_threat
                    pref.hist_alert_type         = req.alert_type
                else:
                    session.add(UserPreferenceDB(
                        user_token=req.user_token,
                        historical_mode_enabled=req.enabled,
                        hist_scoring_40_half=req.categories.scoring_40_half,
                        hist_threes_11=req.categories.threes_11,
                        hist_quad_double=req.categories.quad_double_threat,
                        hist_alert_type=req.alert_type,
                    ))
                session.commit()
        except Exception as exc:
            log.error("DB: update_historical failed – %s", exc)
    hist_mode = {
        "enabled": req.enabled, "alert_type": req.alert_type,
        "categories": {
            "scoring_40_half":    req.categories.scoring_40_half,
            "threes_11":          req.categories.threes_11,
            "quad_double_threat": req.categories.quad_double_threat,
        },
    }
    if req.enabled:
        _ensure_radar_running()
    return {"status": "updated", "HistoricalMode": hist_mode}


class SoccerHistoricSettings(BaseModel):
    user_token: str = ""
    enabled:    bool = False
    alert_type: str = "silent"
    categories: dict[str, bool] = {}


@router.post("/settings/soccer-historic")
def update_soccer_historic(req: SoccerHistoricSettings):
    cats = {str(k): bool(v) for k, v in (req.categories or {}).items()}
    if db.engine is not None and req.user_token:
        try:
            with Session(db.engine) as session:
                row = session.get(SoccerHistoricPrefDB, req.user_token)
                if row:
                    row.enabled    = req.enabled
                    row.alert_type = req.alert_type
                    row.categories = cats
                    row.updated_at = datetime.now(UTC)
                else:
                    session.add(SoccerHistoricPrefDB(
                        user_token=req.user_token, enabled=req.enabled,
                        alert_type=req.alert_type, categories=cats,
                    ))
                session.commit()
        except Exception as exc:
            log.error("DB: update_soccer_historic failed – %s", exc)
    return {"status": "updated", "soccer_historic": {
        "enabled": req.enabled, "alert_type": req.alert_type, "categories": cats,
    }}


class GlobalThresholdsRequest(BaseModel):
    pts_threshold:       int  = 40
    triple_double_watch: bool = True
    pts_per_quarter:     int  = 15


@router.post("/settings/thresholds")
def update_thresholds(req: GlobalThresholdsRequest):
    return {"status": "updated", "GlobalThresholds": {
        "pts_threshold":       req.pts_threshold,
        "triple_double_watch": req.triple_double_watch,
        "pts_per_quarter":     req.pts_per_quarter,
    }}


# ── Token Registration ─────────────────────────────────────────────────────────

class RegisterTokenRequest(BaseModel):
    push_token: str
    sound_channel: str = "classic_alarm"
    old_token: str     = ""
    language: str      = "en"


@router.post("/register-token")
def register_token(req: RegisterTokenRequest):
    if not req.push_token:
        return {"status": "error", "detail": "empty push_token"}
    # If the FCM token rotated, migrate all user data before saving the new token.
    if req.old_token and req.old_token != req.push_token:
        _migrate_token(req.old_token, req.push_token)
    # Persist sound_channel to DB (per-user, survives restarts)
    if db.engine is not None:
        try:
            with Session(db.engine) as session:
                pref = session.get(UserPreferenceDB, req.push_token)
                if pref:
                    pref.sound_channel = req.sound_channel
                    pref.language = req.language or "en"
                else:
                    session.add(UserPreferenceDB(
                        user_token=req.push_token,
                        sound_channel=req.sound_channel,
                        language=req.language or "en",
                    ))
                session.commit()
        except Exception as exc:
            log.error("DB: register-token sound_channel save failed – %s", exc)
    _ensure_radar_running()
    return {"status": "token_registered", "push_token": req.push_token}
