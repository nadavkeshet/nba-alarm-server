"""A manual alarm and a favorite share one dedup rule: the event and its threshold.

Both guards (the alarm poller for manual alarms, the radar for favorites) run
here against the real _fire_once and one shared ledger. Before the rule:
- a favorite player at 20 points swallowed a manual alarm at 25 (the player key
  had no threshold, and the poller retired the blocked alarm in silence);
- a manual close-game alarm and a favorite team rang twice for one moment (the
  game keys named their source).
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, UTC

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

import alarm_poller
import db
import monitor

TOKEN = "tokenA-1234567890"
GAME = "401"
TEAM = "2"          # home team, Portland
PLAYER = "3975"


class _StopPoller(BaseException):
    """Raised from the poller's sleep to end the loop after one cycle."""


def _event(diff: int = 20) -> dict:
    """A live Q4 game in the shape both guards read."""
    status = {"type": {"state": "in", "detail": "Q4"}, "period": 4, "displayClock": "6:00"}
    return {
        "id": GAME, "name": "UTAH @ POR", "league": "nba", "status": status,
        "competitions": [{"status": status, "competitors": [
            {"team": {"id": "1"}, "homeAway": "away", "score": str(100 - diff)},
            {"team": {"id": TEAM}, "homeAway": "home", "score": "100"},
        ]}],
    }


def _box(points: int) -> dict:
    return {"boxscore": {"players": [{"statistics": [{
        "names": ["PTS", "REB", "AST", "STL", "BLK", "3PM"],
        "athletes": [{"athlete": {"id": PLAYER, "displayName": "Deni Avdija"},
                      "stats": [str(points), "4", "5", "1", "0", "3"]}],
    }]}]}}


@pytest.fixture
def game(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    db._Base.metadata.create_all(engine)
    monkeypatch.setattr(db, "engine", engine)

    monkeypatch.setattr(monitor, "_FIRED_ALERTS", set())
    monkeypatch.setattr(monitor, "_DB_CHECK_FIRED_FN", None)
    monkeypatch.setattr(monitor, "_DB_PERSIST_FIRED_FN", None)

    state = {"event": _event(), "box": _box(0), "pushes": []}

    monkeypatch.setattr(monitor, "_send_push_notification",
                        lambda **kw: state["pushes"].append(("radar", kw["title"])))
    monkeypatch.setattr(monitor, "api_fetch_boxscore", lambda gid: state["box"])

    monkeypatch.setattr(alarm_poller, "_send_push_notification",
                        lambda **kw: state["pushes"].append(("manual", kw["title"])))
    monkeypatch.setattr(alarm_poller, "get_games_by_id", lambda league: {GAME: state["event"]})
    monkeypatch.setattr(alarm_poller, "_fetch_game_summary", lambda gid: state["box"])
    monkeypatch.setattr(alarm_poller, "_get_user_language_from_db", lambda token: "en")
    monkeypatch.setattr(alarm_poller, "next_game_start", lambda leagues=None: None)

    async def stop_after_cycle(_seconds):
        raise _StopPoller

    monkeypatch.setattr(alarm_poller, "_poller_sleep", stop_after_cycle)

    def manual(condition: str, threshold: int) -> None:
        target = GAME if condition == "score_diff" else PLAYER
        eastern = (datetime.now(UTC) - timedelta(hours=5)).strftime("%Y%m%d")
        with Session(engine) as session:
            session.add(db.Alarm(
                user_token=TOKEN, target_id=target, game_id=GAME, game_name="UTAH @ POR",
                condition_type=condition, threshold=threshold,
                start_quarter=4 if condition == "score_diff" else 0,
                league="nba", game_date=eastern, is_active=True,
            ))
            session.commit()

    def radar(prefs: dict) -> None:
        monitor._run_radar_tick_for_user(TOKEN, "classic_alarm", prefs, [state["event"]], {})

    def poller() -> None:
        with pytest.raises(_StopPoller):
            asyncio.run(alarm_poller._alarm_poller())

    def manual_still_active() -> bool:
        with Session(engine) as session:
            return session.query(db.Alarm).filter(db.Alarm.is_active.is_(True)).count() > 0

    def tick(*, diff: int | None = None, points: int | None = None) -> None:
        """Move the game on, then let both guards look at it."""
        if diff is not None:
            state["event"] = _event(diff)
        if points is not None:
            state["box"] = _box(points)

    state.update(manual=manual, radar=radar, poller=poller, tick=tick,
                 manual_still_active=manual_still_active)
    return state


def _fav_player(threshold: int) -> dict:
    return {"FavoritePlayers": {PLAYER: {"total_pts": threshold, "alert_type": "alarm"}}}


def _fav_team(max_diff: int) -> dict:
    return {"FavoriteTeams": [{"team_id": TEAM, "team_name": "Portland", "league": "nba",
                               "max_diff": max_diff, "start_quarter": 4,
                               "alert_type": "alarm"}]}


# ── Players ──────────────────────────────────────────────────────────────────

def test_favorite_at_20_no_longer_swallows_a_manual_alarm_at_25(game):
    game["manual"]("points", 25)
    prefs = _fav_player(20)

    game["tick"](points=22)
    game["radar"](prefs)
    game["poller"]()
    assert [src for src, _ in game["pushes"]] == ["radar"]   # 20 reached, 25 not yet
    assert game["manual_still_active"]()

    game["tick"](points=26)
    game["radar"](prefs)
    game["poller"]()
    assert [src for src, _ in game["pushes"]] == ["radar", "manual"]


def test_manual_at_20_no_longer_swallows_a_favorite_at_25(game):
    game["manual"]("points", 20)
    prefs = _fav_player(25)

    game["tick"](points=22)
    game["poller"]()
    game["radar"](prefs)
    game["tick"](points=26)
    game["poller"]()
    game["radar"](prefs)

    assert [src for src, _ in game["pushes"]] == ["manual", "radar"]


@pytest.mark.parametrize("radar_first", [True, False])
def test_manual_and_favorite_at_the_same_threshold_ring_once(game, radar_first):
    game["manual"]("points", 25)
    prefs = _fav_player(25)
    game["tick"](points=26)

    if radar_first:
        game["radar"](prefs)
        game["poller"]()
    else:
        game["poller"]()
        game["radar"](prefs)

    assert len(game["pushes"]) == 1
    assert not game["manual_still_active"]()      # already rang, so retired


# ── Games ────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("radar_first", [True, False])
def test_manual_close_game_alarm_and_favorite_team_ring_once(game, radar_first):
    game["manual"]("score_diff", 5)
    prefs = _fav_team(5)
    game["tick"](diff=3)

    if radar_first:
        game["radar"](prefs)
        game["poller"]()
    else:
        game["poller"]()
        game["radar"](prefs)

    assert len(game["pushes"]) == 1
    assert not game["manual_still_active"]()


def test_a_tighter_manual_gap_still_rings_after_the_favorite_team(game):
    game["manual"]("score_diff", 3)
    prefs = _fav_team(5)

    game["tick"](diff=4)
    game["radar"](prefs)
    game["poller"]()
    assert [src for src, _ in game["pushes"]] == ["radar"]   # within 5, not within 3

    game["tick"](diff=2)
    game["radar"](prefs)
    game["poller"]()
    assert [src for src, _ in game["pushes"]] == ["radar", "manual"]


def test_keys_carry_the_threshold_and_not_the_source():
    assert monitor.total_points_key("401", "7", 20) != monitor.total_points_key("401", "7", 25)
    assert monitor.total_points_key("401", "7", "25") == monitor.total_points_key("401", "7", 25)
    assert monitor.close_game_key("401", 4, 5) != monitor.close_game_key("401", 4, 3)
    assert monitor.early_points_key("401", "7", 2, 15) != monitor.early_points_key("401", "7", 3, 15)
