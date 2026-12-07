"""Test and demo pushes. Public and throttled: each one rings a phone."""
import threading
import time

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from monitor import _send_push_notification, start_player_monitoring_job
from store import _get_user_language_from_db


router = APIRouter()


# ── Test Endpoints ─────────────────────────────────────────────────────────────

# The test endpoints are public (shipped apps may call them), and each one
# rings a phone loudly. Throttle them so nobody can flood a device or the
# server: one test per token per _TEST_PUSH_COOLDOWN seconds, and at most
# _TEST_PUSH_MAX_PER_MIN tests a minute across everyone.
_TEST_PUSH_COOLDOWN    = 30
_TEST_PUSH_MAX_PER_MIN = 30
_test_push_lock = threading.Lock()
_test_push_last: dict[str, float] = {}   # token -> monotonic time of last test
_test_push_recent: list[float] = []      # monotonic times of tests in the last minute


def _throttle_test_push(push_token: str) -> None:
    """Raise 429 if this test push would exceed the limits, else record it."""
    now = time.monotonic()
    with _test_push_lock:
        _test_push_recent[:] = [t for t in _test_push_recent if now - t < 60]
        for tok, t in list(_test_push_last.items()):
            if now - t >= _TEST_PUSH_COOLDOWN:
                del _test_push_last[tok]
        if push_token in _test_push_last or len(_test_push_recent) >= _TEST_PUSH_MAX_PER_MIN:
            raise HTTPException(status_code=429,
                                detail="Too many test notifications. Try again shortly.")
        _test_push_last[push_token] = now
        _test_push_recent.append(now)


class TestAlarmRequest(BaseModel):
    push_token: str
    sound_channel: str = "classic_alarm"


@router.post("/test-alarm")
def test_alarm(req: TestAlarmRequest):
    _throttle_test_push(req.push_token)
    from i18n import t_title as _t_title, t_body_test as _t_body_test
    lang = _get_user_language_from_db(req.push_token)
    _send_push_notification(
        push_token=req.push_token,
        title=_t_title("test", lang),
        body=_t_body_test(lang),
        sound_channel=req.sound_channel,
    )
    return {"status": "test_notification_sent"}


@router.post("/screenshot-alert")
def screenshot_alert(token: str, title: str = "", body: str = "",
                     sound_channel: str = "classic_alarm", alert_type: str = "alarm"):
    """Fire a real, dramatic Clutch Alarm push to one device for App Store capture.
    Env-gated behind SCREENSHOT_DEMO (same flag as the staged matches)."""
    import demo_data
    if not demo_data.DEMO_ENABLED:
        raise HTTPException(status_code=403, detail="screenshot demo disabled")
    title = title or "🔥 Argentina 2-2 France"
    body = body or "88' · Drama 9.4 — it's going to the wire. Don't miss the finish!"
    _send_push_notification(push_token=token, title=title, body=body,
                            sound_channel=sound_channel, alert_type=alert_type)
    return {"sent": True, "title": title, "body": body}


@router.get("/test-player-alarm")
def test_player_alarm(
    push_token: str,
    condition: str     = "triple_double",
    player_name: str   = "Test Player",
    pts_threshold: int = 20,
    sound_channel: str = "classic_alarm",
):
    _throttle_test_push(push_token)
    threading.Thread(
        target=start_player_monitoring_job,
        kwargs={
            "game_id": "test", "game_name": "Test Game",
            "player_id": "test", "player_name": player_name,
            "push_token": push_token, "sound_channel": sound_channel,
            "condition": condition, "pts_threshold": pts_threshold,
            "test_mode": True,
        },
        daemon=True,
    ).start()
    return {
        "status":      "test_player_alarm_started",
        "condition":   condition,
        "player_name": player_name,
        "mock_stats":  {"PTS": 25, "REB": 9, "AST": 9, "STL": 2, "BLK": 9},
    }
