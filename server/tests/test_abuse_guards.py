"""Guards on the public endpoints that ring phones or load the server.

- /test-alarm and /test-player-alarm are throttled: one test per token per
  cooldown, and a global cap per minute. Before, anyone holding a token could
  ring that phone in a loop.
- A push with no token is dropped. It used to go to the last token any user
  registered (a single-user leftover): the wrong person.
- Only one roster refresh runs at a time, however often /refresh-rosters is hit.
- No device token is hardcoded in the server source (the repo is public).
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import main
import monitor
from routers import testing

SERVER_DIR = Path(__file__).resolve().parent.parent


@pytest.fixture
def client(monkeypatch):
    sent: list[str] = []
    monkeypatch.setattr(testing, "_send_push_notification",
                        lambda push_token, **kw: sent.append(push_token))
    monkeypatch.setattr(testing, "_get_user_language_from_db", lambda token: "en")
    monkeypatch.setattr(testing, "start_player_monitoring_job",
                        lambda **kw: sent.append(kw["push_token"]))
    testing._test_push_last.clear()
    testing._test_push_recent.clear()
    c = TestClient(main.app)
    c.sent = sent
    yield c
    testing._test_push_last.clear()
    testing._test_push_recent.clear()


def _test_alarm(client, token):
    return client.post("/test-alarm", json={"push_token": token})


def test_test_alarm_once_per_token_within_cooldown(client):
    assert _test_alarm(client, "tok-a").status_code == 200
    assert _test_alarm(client, "tok-a").status_code == 429
    assert _test_alarm(client, "tok-b").status_code == 200   # other users unaffected
    assert client.sent == ["tok-a", "tok-b"]


def test_test_alarm_allowed_again_after_cooldown(client, monkeypatch):
    monkeypatch.setattr(testing, "_TEST_PUSH_COOLDOWN", 0)
    assert _test_alarm(client, "tok-a").status_code == 200
    assert _test_alarm(client, "tok-a").status_code == 200


def test_global_cap_per_minute(client, monkeypatch):
    monkeypatch.setattr(testing, "_TEST_PUSH_MAX_PER_MIN", 2)
    assert _test_alarm(client, "tok-1").status_code == 200
    assert _test_alarm(client, "tok-2").status_code == 200
    assert _test_alarm(client, "tok-3").status_code == 429
    assert client.sent == ["tok-1", "tok-2"]


def test_test_player_alarm_shares_the_limit(client):
    r = client.get("/test-player-alarm", params={"push_token": "tok-a"})
    assert r.status_code == 200
    assert r.json()["status"] == "test_player_alarm_started"   # response shape unchanged
    assert client.get("/test-player-alarm", params={"push_token": "tok-a"}).status_code == 429
    assert _test_alarm(client, "tok-a").status_code == 429


def test_push_without_token_is_dropped(monkeypatch):
    calls = []
    monkeypatch.setattr(monitor, "_firebase_ready", True)
    monkeypatch.setattr(monitor.fb_messaging, "send", lambda msg: calls.append(msg))
    monitor._send_push_notification(push_token="", title="t", body="b")
    assert calls == []


def test_roster_refresh_runs_one_at_a_time(monkeypatch):
    runs = []
    monkeypatch.setattr(monitor, "_update_all_rosters", lambda: runs.append(1))
    with monitor._ROSTER_REFRESH_LOCK:            # a refresh is in progress
        monitor.update_all_rosters()
    assert runs == []
    monitor.update_all_rosters()                  # free again
    assert runs == [1]
    assert not monitor._ROSTER_REFRESH_LOCK.locked()


def test_no_fcm_token_hardcoded_in_server_source():
    fcm_token = re.compile(r"[A-Za-z0-9_-]{11,}:APA91[A-Za-z0-9_-]{40,}")
    offenders = [p.name for p in SERVER_DIR.glob("*.py")
                 if fcm_token.search(p.read_text(encoding="utf-8"))]
    assert offenders == []
