"""The football tick must evaluate follows even when no alarm row is active.

Followed teams / competitions, player favorites, historic moments and
pre-match reminders are not rows in soccer_alarms. An early return on an
empty soccer_alarms table used to skip all of them whenever nobody had a
per-match football alarm (the Android "football radar" switch is a
competition follow, so it never kept that table non-empty).
"""
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool

import main
import soccer_monitor as sm


def _wire_empty_alarm_table(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    main._Base.metadata.create_all(engine)
    monkeypatch.setattr(sm, "_db_engine", engine)
    monkeypatch.setattr(sm, "_alarm_model", main.SoccerAlarmDB)


def test_follows_and_prematch_run_without_any_alarm_row(monkeypatch):
    _wire_empty_alarm_table(monkeypatch)
    spec = {"id": 1, "user_token": "tok", "competitions": ["premier_league"],
            "team_ids": None, "alert_type": "alarm", "threshold": 7,
            "notify_at_kickoff": False, "config": {}}
    detail = {"id": "bsd-1", "status": "live", "home": {"id": "10"}, "away": {"id": "20"}}
    monkeypatch.setattr(sm, "_load_follow_specs", lambda: [spec])
    monkeypatch.setattr(sm, "_load_historic_state", lambda: ({}, {}))
    monkeypatch.setattr(sm, "_load_player_follow_specs", lambda: [])
    monkeypatch.setattr(sm.ss, "get_live_matches", lambda comps: [{"id": "bsd-1"}])
    monkeypatch.setattr(sm.ss, "get_soccer_match_detail", lambda cid: detail)
    monkeypatch.setattr(sm, "_match_drama", lambda d: None)
    expanded, prematch = [], []
    monkeypatch.setattr(sm, "_expand_follow_criteria",
                        lambda s, cid, d: expanded.append((s["id"], cid)) or [])
    monkeypatch.setattr(sm, "_prematch_pass", lambda: prematch.append(1))

    sm._tick()

    assert expanded == [(1, "bsd-1")]   # the followed competition's live match was checked
    assert prematch == [1]              # pre-match reminders ran too


def test_empty_tick_with_nothing_followed_is_quiet(monkeypatch):
    _wire_empty_alarm_table(monkeypatch)
    monkeypatch.setattr(sm, "_load_follow_specs", lambda: [])
    monkeypatch.setattr(sm, "_load_historic_state", lambda: ({}, {}))
    monkeypatch.setattr(sm, "_load_player_follow_specs", lambda: [])
    fetched = []
    monkeypatch.setattr(sm.ss, "get_live_matches", lambda comps: fetched.append(comps) or [])
    monkeypatch.setattr(sm, "_prematch_pass", lambda: None)

    sm._tick()

    assert fetched == []                # no competition to scan, no network calls
