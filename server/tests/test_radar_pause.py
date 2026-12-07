"""Pausing a favorite player or team stops its radar alerts.

The ON/OFF switch on each favorite in the app sets `paused` in the DB. The
radar's user loader (`store._get_all_users_for_radar`) used to ignore it, so a
paused favorite kept alerting. Paused rows are now left out, the same way paused
followed leagues and paused soccer favorites already are: a paused favorite
behaves as if it were not a favorite at all.
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

import db as db_module
import store
import monitor

TOKEN = "tokenA-1234567890"
TEAM_ID = "2"          # home team in the test game
PLAYER_ID = "3975"     # scores 31 in the test box score


def _close_q4_game(diff: int = 3) -> dict:
    return {
        "id": "401",
        "name": "UTAH @ POR",
        "league": "nba",
        "competitions": [{
            "status": {"type": {"state": "in", "detail": "Q4"}, "period": 4},
            "competitors": [
                {"team": {"id": "1"}, "homeAway": "away", "score": str(100 - diff)},
                {"team": {"id": TEAM_ID}, "homeAway": "home", "score": "100"},
            ],
        }],
    }


BOX_SCORE = {
    "boxscore": {"players": [{"statistics": [{
        "names": ["PTS", "REB", "AST", "STL", "BLK", "3PM"],
        "athletes": [{"athlete": {"id": PLAYER_ID, "displayName": "Star Guard"},
                      "stats": ["31", "4", "5", "1", "0", "3"]}],
    }]}]},
}


@pytest.fixture
def db(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False})
    db_module._Base.metadata.create_all(engine)
    monkeypatch.setattr(db_module, "engine", engine)

    def add_team(paused: bool, team_id: str = TEAM_ID) -> None:
        with Session(engine) as session:
            session.add(db_module.FavoriteTeamDB(
                user_token=TOKEN, team_id=team_id, team_name="Portland", league="nba",
                score_gap=5, start_quarter=4, alert_type="alarm", paused=paused))
            session.commit()

    def add_player(paused: bool, player_id: str = PLAYER_ID) -> None:
        with Session(engine) as session:
            session.add(db_module.FavoritePlayerDB(
                user_token=TOKEN, target_id=player_id, target_name="Star Guard",
                league="nba", total_pts=20, alert_type="alarm", paused=paused))
            session.commit()

    return add_team, add_player


def _prefs() -> dict:
    users = {u["token"]: u for u in store._get_all_users_for_radar()}
    return users[TOKEN]["prefs"]


def _tick(monkeypatch, prefs: dict, game: dict) -> list[dict]:
    """One radar pass for one user over one live game; returns the pushes sent."""
    sent: list[dict] = []
    monkeypatch.setattr(monitor, "_send_push_notification", lambda **kw: sent.append(kw))
    monkeypatch.setattr(monitor, "_fire_once", lambda key, token="": True)
    monkeypatch.setattr(monitor, "_has_manual_alarm", lambda gid: False)
    monkeypatch.setattr(monitor, "_has_manual_player_alarm", lambda pid: False)
    monkeypatch.setattr(monitor, "api_fetch_boxscore", lambda gid: BOX_SCORE)
    monitor._run_radar_tick_for_user(TOKEN, "classic_alarm", prefs, [game], {})
    return sent


def test_loader_leaves_out_paused_favorites(db):
    add_team, add_player = db
    add_team(paused=False, team_id="10")
    add_team(paused=True, team_id="20")
    add_player(paused=False, player_id="100")
    add_player(paused=True, player_id="200")

    prefs = _prefs()

    assert [t["team_id"] for t in prefs["FavoriteTeams"]] == ["10"]
    assert list(prefs["FavoritePlayers"]) == ["100"]


def test_paused_team_sends_no_close_game_alert(db, monkeypatch):
    add_team, _ = db
    add_team(paused=True)
    assert _tick(monkeypatch, _prefs(), _close_q4_game()) == []


def test_active_team_still_sends_its_close_game_alert(db, monkeypatch):
    add_team, _ = db
    add_team(paused=False)
    assert len(_tick(monkeypatch, _prefs(), _close_q4_game())) == 1


def test_paused_player_sends_no_points_alert(db, monkeypatch):
    _, add_player = db
    add_player(paused=True)
    # A blowout, so only a player alert could fire.
    assert _tick(monkeypatch, _prefs(), _close_q4_game(diff=25)) == []


def test_active_player_still_sends_its_points_alert(db, monkeypatch):
    _, add_player = db
    add_player(paused=False)
    assert len(_tick(monkeypatch, _prefs(), _close_q4_game(diff=25))) == 1


def test_paused_team_does_not_silence_a_favorite_player_in_its_game(db, monkeypatch):
    # Pausing the team must not skip the whole game: the player's alert still fires.
    add_team, add_player = db
    add_team(paused=True)
    add_player(paused=False)
    sent = _tick(monkeypatch, _prefs(), _close_q4_game(diff=25))
    assert len(sent) == 1
    assert "31" in sent[0]["body"]


def test_paused_team_game_still_reaches_the_global_radar(db, monkeypatch):
    # A paused favorite is treated like any other team, so the user's general
    # close-game radar still covers its game.
    add_team, _ = db
    add_team(paused=True)
    prefs = _prefs()
    prefs["GlobalGameRadar"] = {"enabled": True, "max_diff": 5, "start_quarter": 4,
                                "alert_type": "alarm", "leagues": ["nba"]}
    assert len(_tick(monkeypatch, prefs, _close_q4_game())) == 1
