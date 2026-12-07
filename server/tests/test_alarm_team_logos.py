"""Alarm cards on the Active screen show both teams' logos, in every league.

The logo used to come only from a static abbreviation table that covers the
NBA but misses many European and Israeli teams (Maccabi and Hapoel Tel Aviv
among them), and some 365scores teams have no abbreviation at all ('???').
Those cards fell back to colored circles. Now a table miss reads the teams
from the alarm's 365scores game.
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

import basketball_leagues as bl
import basketball_source
import db as db_module
import main
from score365_adapter import _365_TEAM_IDS, _365_team_crest_url

HOME_ID, AWAY_ID = 990001, 990002          # not in any static table
HOME_LOGO, AWAY_LOGO = _365_team_crest_url(HOME_ID), _365_team_crest_url(AWAY_ID)


def _game(home_sym: str | None = "ZZH", away_sym: str | None = "ZZA", inverted: bool = False) -> dict:
    def comp(tid: int, sym: str | None) -> dict:
        c = {"id": tid, "name": f"Team {tid}", "shortName": f"T{tid}"}
        if sym is not None:
            c["symbolicName"] = sym
        return c
    return {"homeCompetitor": comp(HOME_ID, home_sym),
            "awayCompetitor": comp(AWAY_ID, away_sym),
            "isHomeAwayInverted": inverted}


@pytest.fixture
def upstream(monkeypatch):
    """Fake 365scores game detail; records which game ids were fetched."""
    bl._GAME_TEAMS_CACHE.clear()
    state = {"game": _game(), "calls": []}

    def fake_detail(native):
        state["calls"].append(native)
        game = state["game"]
        if isinstance(game, Exception):
            raise game
        return game

    monkeypatch.setattr(basketball_source, "_s365_game_detail", fake_detail)
    yield state
    bl._GAME_TEAMS_CACHE.clear()


def test_nba_table_hit_needs_no_upstream_call(upstream):
    home, away = bl._alarm_team_logos("123", "BOS", "LAL")
    assert home == f"{bl._365_CDN}{_365_TEAM_IDS['BOS']}"
    assert away == f"{bl._365_CDN}{_365_TEAM_IDS['LAL']}"
    assert upstream["calls"] == []


def test_table_miss_reads_logos_from_the_game(upstream):
    assert bl._alarm_team_logos("4567", "ZZH", "ZZA") == (HOME_LOGO, AWAY_LOGO)
    assert upstream["calls"] == ["4567"]


def test_s365_prefix_is_stripped(upstream):
    assert bl._alarm_team_logos("s365-4567", "ZZH", "ZZA") == (HOME_LOGO, AWAY_LOGO)
    assert upstream["calls"] == ["4567"]


def test_match_by_abbreviation_beats_position(upstream):
    # The alarm stored the teams the other way round from 365's home/away:
    # each logo still follows its own team.
    assert bl._alarm_team_logos("4567", "ZZA", "ZZH") == (AWAY_LOGO, HOME_LOGO)


def test_teams_without_abbreviation_fall_back_to_position(upstream):
    upstream["game"] = _game(home_sym=None, away_sym=None)
    assert bl._alarm_team_logos("4567", "???", "???") == (HOME_LOGO, AWAY_LOGO)


def test_inverted_game_swaps_home_and_away(upstream):
    upstream["game"] = _game(home_sym=None, away_sym=None, inverted=True)
    assert bl._alarm_team_logos("4567", "???", "???") == (AWAY_LOGO, HOME_LOGO)


def test_only_the_missing_side_is_filled(upstream):
    home, away = bl._alarm_team_logos("4567", "BOS", "ZZA")
    assert home == f"{bl._365_CDN}{_365_TEAM_IDS['BOS']}"
    assert away == AWAY_LOGO


def test_non_365_game_id_is_left_alone(upstream):
    assert bl._alarm_team_logos("bsd-77", "ZZH", "ZZA") == ("", "")
    assert bl._alarm_team_logos(None, "ZZH", "ZZA") == ("", "")
    assert upstream["calls"] == []


def test_teams_are_cached_per_game(upstream):
    bl._alarm_team_logos("4567", "ZZH", "ZZA")
    bl._alarm_team_logos("4567", "ZZH", "ZZA")
    assert upstream["calls"] == ["4567"]


@pytest.mark.parametrize("failure", [None, RuntimeError("365 down")])
def test_failed_lookup_is_not_cached(upstream, failure):
    upstream["game"] = failure
    assert bl._alarm_team_logos("4567", "ZZH", "ZZA") == ("", "")
    upstream["game"] = _game()
    assert bl._alarm_team_logos("4567", "ZZH", "ZZA") == (HOME_LOGO, AWAY_LOGO)
    assert upstream["calls"] == ["4567", "4567"]


def test_active_monitors_returns_logos_for_non_nba_alarm(upstream, monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    db_module._Base.metadata.create_all(engine)
    monkeypatch.setattr(db_module, "engine", engine)
    with Session(engine) as session:
        session.add(db_module.Alarm(
            user_token="tok-logos", target_id="4567", target_name="ZZA at ZZH",
            condition_type="score_diff", threshold=5, start_quarter=4,
            game_id="4567", home_team_id="ZZH", away_team_id="ZZA",
            league="winner_league", is_active=True))
        session.commit()

    res = TestClient(main.app).get("/active-monitors", params={"user_token": "tok-logos"})
    assert res.status_code == 200
    [alarm] = res.json()["db_alarms"]
    assert (alarm["home_logo"], alarm["away_logo"]) == (HOME_LOGO, AWAY_LOGO)
    assert "_game_id" not in alarm   # internal key never reaches the app
