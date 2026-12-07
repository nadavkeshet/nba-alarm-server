"""Handled failures stay handled, but they are no longer silent.

These paths deliberately carry on when something fails (a missed alarm is
worse than a duplicate), so the behaviour is unchanged. What changed is that
each failure now leaves a log line. ruff rules S110/S112 keep new silent
`except: pass` blocks out.
"""
from __future__ import annotations

import logging

import db
import monitor
import soccer_historic
import store


def test_dedup_db_check_failure_still_fires_and_warns(monkeypatch, caplog):
    def broken_check(key):
        raise RuntimeError("db down")

    monkeypatch.setattr(monitor, "_FIRED_ALERTS", set())
    monkeypatch.setattr(monitor, "_DB_CHECK_FIRED_FN", broken_check)
    monkeypatch.setattr(monitor, "_DB_PERSIST_FIRED_FN", None)
    with caplog.at_level(logging.WARNING):
        assert monitor._fire_once("game_q4", "tok") is True     # fail open: still rings
    assert "fired-alert DB check failed" in caplog.text
    assert monitor._fire_once("game_q4", "tok") is False         # memory still dedups


def test_language_lookup_failure_falls_back_to_english_and_warns(monkeypatch, caplog):
    class BrokenEngine:
        pass   # any use inside Session() raises

    monkeypatch.setattr(db, "engine", BrokenEngine())
    with caplog.at_level(logging.WARNING):
        assert store._get_user_language_from_db("tok") == "en"
    assert "user language DB read failed" in caplog.text


def test_one_broken_historic_detector_does_not_hide_the_others(monkeypatch, caplog):
    def boom(*a, **k):
        raise ValueError("bad payload")

    monkeypatch.setattr(soccer_historic, "_base_params",
                        lambda m: {"home_score": 0, "away_score": 0})
    monkeypatch.setattr(soccer_historic, "_detect_scoreline", boom)
    for name in ("_detect_player_feats", "_detect_discipline", "_detect_rarities", "_detect_shootout"):
        monkeypatch.setattr(soccer_historic, name, lambda *a, _n=name, **k: [{"category": _n}])

    with caplog.at_level(logging.WARNING):
        out = soccer_historic.detect_historic({"id": "m1"})
    assert [m["category"] for m in out] == [
        "_detect_player_feats", "_detect_discipline", "_detect_rarities", "_detect_shootout"]
    assert "historic: scoreline detector failed: bad payload" in caplog.text
