"""Tests for 365scores basketball status normalization (_translate_status).

365scores names overtime "OT" (live) and "Final/OT" (finished). The overtime
check also meant to accept the spelled-out "Overtime", but compared it with a
capital O against a lowercased string, so that branch could never match.
"""

from score365_adapter import _translate_status


def _live(text, clock="5:00"):
    return _translate_status({"statusGroup": 3, "statusText": text, "gameTimeDisplay": clock})


def test_scheduled_is_pre():
    out = _translate_status({"statusGroup": 2, "statusText": "Scheduled"})
    assert out["type"]["state"] == "pre"
    assert out["period"] == 0


def test_final_and_final_ot():
    assert _translate_status({"statusGroup": 4, "statusText": "Final"})["type"]["detail"] == "Final"
    assert _translate_status({"statusGroup": 4, "statusText": "Final/OT"})["type"]["detail"] == "Final/OT"


def test_live_quarter_keeps_period_and_clock():
    out = _live("Q3", "7:12")
    assert out["type"]["state"] == "in"
    assert out["period"] == 3
    assert out["displayClock"] == "7:12"


def test_halftime():
    out = _live("Halftime")
    assert out["period"] == 2
    assert out["type"]["detail"] == "Halftime"


def test_ot_is_overtime_period():
    out = _live("OT")
    assert out["period"] == 5
    assert out["type"]["detail"] == "Overtime"


def test_spelled_out_overtime_is_overtime_period():
    for text in ("Overtime", "overtime"):
        out = _live(text)
        assert out["period"] == 5, text
        assert out["type"]["detail"] == "Overtime", text
