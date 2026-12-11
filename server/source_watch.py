"""
Tell the admin when 365scores stops answering, and when it comes back.

All basketball alerts depend on 365scores. When it is down nothing rings, and
until now the only trace was a log line nobody reads. This module turns the
adapter's health record into one push when the outage starts and one when it
ends, sent to ADMIN_FCM_TOKEN, the same admin device the schema canary in
monitor.py uses. Without that variable it only logs.

The radar calls check_source() on every tick. The push goes out as a silent
notification and is kept out of the user's notification history.

ADMIN_PUSH_ON_START=1 also sends a "watch is active" push at startup, to check
the delivery path end to end on a real phone.
"""

from __future__ import annotations

import logging
import os
import threading
from collections.abc import Callable
from datetime import UTC, datetime

log = logging.getLogger("nba_monitor")

# How long 365scores must stay silent before we call it down. Short blips are
# normal; five minutes of nothing means alerts are being missed.
DOWN_AFTER_S = 5 * 60

Sender = Callable[[str, str, str], None]   # (token, title, body)

_lock = threading.Lock()
_alerted_down_since: float | None = None   # the outage we already reported


def admin_tokens() -> list[str]:
    token = os.environ.get("ADMIN_FCM_TOKEN", "").strip()
    return [token] if token else []


def _notify(send: Sender, title: str, body: str) -> None:
    for token in admin_tokens():
        try:
            send(token, title, body)
        except Exception as exc:
            log.warning("SOURCE_WATCH: admin push failed: %s", exc)


def _hhmm(ts: float) -> str:
    return datetime.fromtimestamp(ts, UTC).strftime("%H:%M UTC")


def check_source(health: dict, now: float, send: Sender) -> None:
    """Push once when an outage passes DOWN_AFTER_S, and once when it ends."""
    global _alerted_down_since
    down_since = health.get("down_since")

    with _lock:
        if down_since is not None and now - down_since >= DOWN_AFTER_S:
            if _alerted_down_since is not None:
                return                      # already reported this outage
            _alerted_down_since = down_since
            event = "down"
        elif down_since is None and _alerted_down_since is not None:
            started = _alerted_down_since
            _alerted_down_since = None
            event = "up"
        else:
            return

    if event == "down":
        minutes = int((now - down_since) // 60)
        log.error(
            "RADAR_API_DOWN: 365scores has not answered since %s (%d min) – "
            "alerts are being missed until it recovers.",
            _hhmm(down_since), minutes,
        )
        _notify(
            send,
            "⚠️ 365scores is down",
            f"No answer since {_hhmm(down_since)} ({minutes} min). Alerts are not going out.",
        )
    else:
        minutes = max(1, int((now - started) // 60))
        log.warning("SOURCE_UP: 365scores answers again after %d min.", minutes)
        _notify(
            send,
            "✅ 365scores is back",
            f"Answering again after about {minutes} min.",
        )


def startup_ping(send: Sender) -> None:
    """With ADMIN_PUSH_ON_START=1, confirm on the admin phone that pushes arrive."""
    if os.environ.get("ADMIN_PUSH_ON_START") != "1":
        return
    if not admin_tokens():
        log.warning("SOURCE_WATCH: ADMIN_PUSH_ON_START is set but ADMIN_FCM_TOKEN is empty.")
        return
    log.info("SOURCE_WATCH: sending startup ping to %d admin token(s).", len(admin_tokens()))
    _notify(send, "Clutch server started", "Source watch is active.")


def _reset_for_tests() -> None:
    global _alerted_down_since
    with _lock:
        _alerted_down_since = None
