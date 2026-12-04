"""Late games keep alerting after Eastern midnight, without repeats.

The "alert day" picks which games the radar scans and how long a fired alert
stays deduplicated. It used to roll over at Eastern midnight (05:00 UTC, 07:00
Israel in winter), mid-fourth-quarter for a 10 pm ET tip-off: the game dropped
out of the radar and its dedup records were forgotten. It now rolls over at
08:00 UTC, when no tracked game is live.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

import main
import monitor

LATE_GAME_DAY = "20261204"   # Eastern date the late game tipped off on


class _FrozenDatetime(datetime):
    frozen: datetime | None = None

    @classmethod
    def now(cls, tz=None):
        return cls.frozen


def _freeze(monkeypatch, iso_utc: str) -> None:
    _FrozenDatetime.frozen = datetime.fromisoformat(iso_utc).replace(tzinfo=timezone.utc)
    monkeypatch.setattr(monitor, "datetime", _FrozenDatetime)
    monkeypatch.setattr(main, "datetime", _FrozenDatetime)


def _late_game(diff: int = 3, period: int = 4, state: str = "in") -> dict:
    return {
        "id": "401",
        "name": "UTAH @ POR",
        "league": "nba",
        "competitions": [{
            "status": {"type": {"state": state, "detail": f"Q{period}"}, "period": period},
            "competitors": [
                {"team": {"id": "1"}, "homeAway": "away", "score": str(100 - diff)},
                {"team": {"id": "2"}, "homeAway": "home", "score": "100"},
            ],
        }],
    }


RADAR_USER = {
    "token": "tokenA-1234567890",
    "channel": "classic_alarm",
    "language": "en",
    "prefs": {
        "FavoritePlayers": {},
        "FavoriteTeams": [],
        "FavoriteLeagues": [],
        "GlobalGameRadar": {"enabled": True, "max_diff": 5, "start_quarter": 4,
                            "alert_type": "alarm", "leagues": ["nba"]},
        "HistoricalMode": {"enabled": False, "categories": {}},
    },
}


@pytest.fixture
def radar(monkeypatch):
    """Radar with a fake feed: the late game is listed under its tip-off day."""
    sent: list[dict] = []
    state = {"game": _late_game()}
    monkeypatch.setattr(monitor, "_FIRED_ALERTS", set())
    monkeypatch.setattr(monitor, "_DB_CHECK_FIRED_FN", None)
    monkeypatch.setattr(monitor, "_DB_PERSIST_FIRED_FN", None)
    monkeypatch.setattr(monitor, "_send_push_notification", lambda **kw: sent.append(kw))
    monkeypatch.setattr(monitor, "api_fetch_games",
                        lambda date, league="nba": [state["game"]] if date == LATE_GAME_DAY else [])

    def tick(iso_utc: str) -> int:
        _freeze(monkeypatch, iso_utc)
        monitor._run_radar_tick([RADAR_USER])
        return len(sent)

    return tick, state


def test_late_game_still_alerts_after_eastern_midnight(radar):
    tick, _ = radar
    # 05:30 UTC = 00:30 Eastern next day = 07:30 Israel; the game is in Q4.
    assert tick("2026-12-05T05:30:00") == 1


def test_alert_sent_before_midnight_is_not_repeated_after(radar):
    tick, _ = radar
    assert tick("2026-12-05T04:50:00") == 1   # 06:50 Israel
    assert tick("2026-12-05T05:10:00") == 1   # 07:10 Israel: no second push
    assert tick("2026-12-05T07:30:00") == 1   # 09:30 Israel: still none


def test_finished_late_game_sends_nothing(radar):
    tick, state = radar
    state["game"] = _late_game(state="post")
    assert tick("2026-12-05T05:30:00") == 0


def test_dedup_survives_eastern_midnight(monkeypatch):
    monkeypatch.setattr(monitor, "_FIRED_ALERTS", set())
    monkeypatch.setattr(monitor, "_DB_CHECK_FIRED_FN", None)
    monkeypatch.setattr(monitor, "_DB_PERSIST_FIRED_FN", None)
    _freeze(monkeypatch, "2026-12-05T04:59:00")
    assert monitor._fire_once("401_fav_q4", "userA") is True
    _freeze(monkeypatch, "2026-12-05T05:01:00")
    assert monitor._fire_once("401_fav_q4", "userA") is False


def test_prune_keeps_the_current_alert_day(monkeypatch):
    monkeypatch.setattr(monitor, "_FIRED_ALERTS",
                        {"20261204_userA_401_fav_q4", "20261203_userA_399_fav_q4"})
    _freeze(monkeypatch, "2026-12-05T06:00:00")   # 08:00 Israel
    monitor._prune_fired_alerts()
    assert monitor._FIRED_ALERTS == {"20261204_userA_401_fav_q4"}


def test_restart_after_eastern_midnight_does_not_resend(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False})
    main._Base.metadata.create_all(engine)
    with Session(engine) as session:
        session.add(main.FiredAlertDB(key="20261204_userA_401_fav_q4",
                                      fired_at=datetime(2026, 12, 5, 4, 50, tzinfo=timezone.utc)))
        session.add(main.FiredAlertDB(key="20261203_userA_399_fav_q4",
                                      fired_at=datetime(2026, 12, 4, 4, 50, tzinfo=timezone.utc)))
        session.commit()
    monkeypatch.setattr(main, "engine", engine)
    monkeypatch.setattr(monitor, "_FIRED_ALERTS", set())
    monkeypatch.setattr(monitor, "_DB_CHECK_FIRED_FN", None)
    monkeypatch.setattr(monitor, "_DB_PERSIST_FIRED_FN", None)

    _freeze(monkeypatch, "2026-12-05T06:00:00")   # server restarts at 08:00 Israel
    main._load_fired_alerts_from_db()

    assert monitor._fire_once("401_fav_q4", "userA") is False
    with Session(engine) as session:
        left = {row.key for row in session.query(main.FiredAlertDB).all()}
    assert left == {"20261204_userA_401_fav_q4"}


@pytest.mark.parametrize("hour", [0, 3, 4, 8, 9, 12, 18, 23])
def test_alert_day_matches_eastern_day_outside_the_late_window(monkeypatch, hour):
    # Only 05:00-08:00 UTC (07:00-10:00 Israel) changes; every other hour keeps
    # the Eastern date the server always used.
    iso = f"2026-12-05T{hour:02d}:30:00"
    _freeze(monkeypatch, iso)
    eastern = (_FrozenDatetime.frozen - timedelta(hours=5)).strftime("%Y%m%d")
    assert monitor._alert_day() == eastern


@pytest.mark.parametrize("hour", [5, 6, 7])
def test_alert_day_stays_on_the_late_games_day_until_08_utc(monkeypatch, hour):
    _freeze(monkeypatch, f"2026-12-05T{hour:02d}:30:00")
    assert monitor._alert_day() == LATE_GAME_DAY
