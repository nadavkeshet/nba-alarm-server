"""365scores outage alert: the adapter must tell "down" from "no games", and the
admin gets one push when an outage starts and one when it ends, never a stream."""
from __future__ import annotations

import pytest

import score365_adapter as s365
import source_watch

TOKEN = "admin-device-token"


# ── adapter health ────────────────────────────────────────────────────────────

class _FakeClient:
    """Stand-in for Client365. `answers` maps endpoint -> JSON, or an exception."""

    answers: dict = {}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def get(self, endpoint, params=None):
        result = self.answers[endpoint]
        if isinstance(result, Exception):
            raise result
        return result


@pytest.fixture
def adapter(monkeypatch):
    monkeypatch.setattr(s365, "Client365", _FakeClient)
    monkeypatch.setattr(s365, "_window_cache", {})
    monkeypatch.setattr(s365, "_last_answer", None)
    monkeypatch.setattr(s365, "_down_since", None)
    return s365


def _all(value):
    return dict.fromkeys(("/games/current/", "/games/results/", "/games/fixtures/"), value)


def test_every_endpoint_failing_marks_the_source_down(adapter):
    _FakeClient.answers = _all(ConnectionError("boom"))
    assert adapter._fetch_competition_window(103) == []
    health = adapter.source_health()
    assert health["down_since"] is not None
    assert health["last_answer"] is None


def test_an_answer_with_zero_games_is_up_not_down(adapter):
    # A quiet day: 365scores answers, there are simply no games.
    _FakeClient.answers = _all({"games": []})
    assert adapter._fetch_competition_window(103) == []
    health = adapter.source_health()
    assert health["down_since"] is None
    assert health["last_answer"] is not None


def test_one_endpoint_answering_is_enough_to_count_as_up(adapter):
    _FakeClient.answers = _all(ConnectionError("boom"))
    _FakeClient.answers["/games/current/"] = {"games": [{"id": 1}]}
    adapter._fetch_competition_window(103)
    assert adapter.source_health()["down_since"] is None


def test_recovery_clears_the_outage(adapter):
    _FakeClient.answers = _all(ConnectionError("boom"))
    adapter._fetch_competition_window(103)
    assert adapter.source_health()["down_since"] is not None
    adapter._window_cache.clear()
    _FakeClient.answers = _all({"games": []})
    adapter._fetch_competition_window(103)
    assert adapter.source_health()["down_since"] is None


# ── the watch ─────────────────────────────────────────────────────────────────

@pytest.fixture
def sent(monkeypatch):
    monkeypatch.setenv("ADMIN_FCM_TOKEN", TOKEN)
    monkeypatch.delenv("ADMIN_PUSH_ON_START", raising=False)
    source_watch._reset_for_tests()
    pushes: list[tuple[str, str, str]] = []
    yield pushes
    source_watch._reset_for_tests()


def _send(pushes):
    return lambda token, title, body: pushes.append((token, title, body))


T0 = 1_000_000.0
DOWN = {"last_answer": T0 - 60, "down_since": T0}
UP = {"last_answer": T0, "down_since": None}


def test_short_blip_sends_nothing(sent):
    source_watch.check_source(DOWN, T0 + 60, _send(sent))
    assert sent == []


def test_outage_past_five_minutes_pushes_once(sent):
    source_watch.check_source(DOWN, T0 + 5 * 60, _send(sent))
    assert len(sent) == 1
    token, title, body = sent[0]
    assert token == TOKEN
    assert "down" in title
    # Still down on every later tick: no second push.
    for minute in range(6, 60):
        source_watch.check_source(DOWN, T0 + minute * 60, _send(sent))
    assert len(sent) == 1


def test_recovery_pushes_once_after_an_outage(sent):
    source_watch.check_source(DOWN, T0 + 10 * 60, _send(sent))
    source_watch.check_source(UP, T0 + 12 * 60, _send(sent))
    source_watch.check_source(UP, T0 + 13 * 60, _send(sent))
    assert [title for _, title, _ in sent] == ["⚠️ 365scores is down", "✅ 365scores is back"]
    assert "12 min" in sent[1][2]


def test_quiet_day_never_pushes(sent):
    for minute in range(120):
        source_watch.check_source(UP, T0 + minute * 60, _send(sent))
    assert sent == []


def test_a_new_outage_after_recovery_is_reported_again(sent):
    source_watch.check_source(DOWN, T0 + 6 * 60, _send(sent))
    source_watch.check_source(UP, T0 + 7 * 60, _send(sent))
    later = {"last_answer": T0 + 7 * 60, "down_since": T0 + 60 * 60}
    source_watch.check_source(later, T0 + 66 * 60, _send(sent))
    assert len(sent) == 3


def test_without_admin_token_it_only_logs(sent, monkeypatch, caplog):
    monkeypatch.delenv("ADMIN_FCM_TOKEN")
    source_watch.check_source(DOWN, T0 + 6 * 60, _send(sent))
    assert sent == []
    assert "RADAR_API_DOWN" in caplog.text


def test_a_failing_send_does_not_raise(sent):
    def broken(token, title, body):
        raise RuntimeError("fcm down too")
    source_watch.check_source(DOWN, T0 + 6 * 60, broken)   # must not raise


# ── startup ping ──────────────────────────────────────────────────────────────

def test_startup_ping_is_off_by_default(sent):
    source_watch.startup_ping(_send(sent))
    assert sent == []


def test_startup_ping_sends_when_enabled(sent, monkeypatch):
    monkeypatch.setenv("ADMIN_PUSH_ON_START", "1")
    source_watch.startup_ping(_send(sent))
    assert len(sent) == 1
    assert sent[0][0] == TOKEN


# ── admin push stays out of the user's history ───────────────────────────────

def test_admin_push_is_silent_and_skips_history(monkeypatch):
    import monitor

    calls = {}

    def fake_send(token, title, body, sound_channel="classic_alarm",
                  alert_type="alarm", save_history=True):
        calls.update(token=token, alert_type=alert_type, save_history=save_history)

    monkeypatch.setattr(monitor, "_send_push_notification", fake_send)
    monitor._send_admin_push(TOKEN, "t", "b")
    assert calls == {"token": TOKEN, "alert_type": "silent", "save_history": False}
