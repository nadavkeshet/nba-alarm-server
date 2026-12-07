"""One cycle of _alarm_poller against a real (in-memory SQLite) alarms table.

The core scaling property: games are fetched once per league, not once per
alarm, no matter how many users watch the same games.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, UTC

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

import db
import alarm_poller
from routers import alarms
import monitor


class _StopPoller(BaseException):
    """Raised from the poller's sleep to end the loop after one cycle."""


def _game(gid, state="in", period=4, home=100, away=97):
    return {
        "id": gid,
        "status": {"type": {"state": state}, "period": period},
        "competitions": [{
            "competitors": [{"score": str(home)}, {"score": str(away)}],
            "status": {"displayClock": "6:00"},
        }],
    }


def _eastern(days_offset=0) -> str:
    dt = datetime.now(UTC) - timedelta(hours=5) + timedelta(days=days_offset)
    return dt.strftime("%Y%m%d")


@pytest.fixture
def poller(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    db._Base.metadata.create_all(engine)
    monkeypatch.setattr(db, "engine", engine)

    env = {"scoreboards": {}, "fetches": [], "summary_fetches": [], "pushes": []}

    def fake_games(league):
        env["fetches"].append(league)
        return {g["id"]: g for g in env["scoreboards"].get(league, [])}

    def fake_summary(game_id):
        env["summary_fetches"].append(game_id)
        return None

    monkeypatch.setattr(alarm_poller, "get_games_by_id", fake_games)
    monkeypatch.setattr(alarm_poller, "_fetch_game_summary", fake_summary)
    monkeypatch.setattr(alarm_poller, "_send_push_notification", lambda **kw: env["pushes"].append(kw))
    monkeypatch.setattr(alarm_poller, "_get_user_language_from_db", lambda token: "en")
    monkeypatch.setattr(alarm_poller, "next_game_start", lambda leagues=None: None)

    monkeypatch.setattr(monitor, "_FIRED_ALERTS", set())
    monkeypatch.setattr(monitor, "_DB_CHECK_FIRED_FN", None)
    monkeypatch.setattr(monitor, "_DB_PERSIST_FIRED_FN", None)

    async def stop_after_cycle(_seconds):
        raise _StopPoller

    monkeypatch.setattr(alarm_poller, "_poller_sleep", stop_after_cycle)

    def add(n=1, *, game="G1", league="nba", threshold=5, condition="score_diff",
            date=None, user_prefix="user"):
        with Session(engine) as session:
            for i in range(n):
                session.add(db.Alarm(
                    user_token=f"{user_prefix}{league}{game}{i}", target_id=game, game_id=game,
                    game_name=game, condition_type=condition, threshold=threshold,
                    start_quarter=4, league=league,
                    game_date=date if date is not None else _eastern(),
                    is_active=True,
                ))
            session.commit()

    def run_cycle():
        with pytest.raises(_StopPoller):
            asyncio.run(alarm_poller._alarm_poller())

    def active_count(**filters):
        with Session(engine) as session:
            q = session.query(db.Alarm).filter(db.Alarm.is_active.is_(True))
            for col, val in filters.items():
                q = q.filter(getattr(db.Alarm, col) == val)
            return q.count()

    env.update(add=add, run_cycle=run_cycle, active_count=active_count)
    return env


def test_one_scoreboard_fetch_per_league_not_per_alarm(poller):
    poller["scoreboards"] = {
        "nba": [_game("G1", home=100, away=97), _game("G2", home=110, away=90)],
        "euroleague": [_game("E1", home=80, away=70)],
    }
    poller["add"](50, game="G1")                     # 50 users on one game
    poller["add"](10, game="G2")                     # a different game, same league
    poller["add"](5, game="E1", league="euroleague")

    poller["run_cycle"]()

    assert sorted(poller["fetches"]) == ["euroleague", "nba"]


def test_close_game_alarms_fire_and_deactivate(poller):
    poller["scoreboards"] = {"nba": [_game("G1", home=100, away=97),     # gap 3: fire
                                     _game("G2", home=110, away=90)]}    # gap 20: wait
    poller["add"](3, game="G1")
    poller["add"](2, game="G2")

    poller["run_cycle"]()

    assert len(poller["pushes"]) == 3
    assert poller["active_count"](game_id="G1") == 0     # fired, so retired
    assert poller["active_count"](game_id="G2") == 2     # still watching


def test_fired_alarms_do_not_fire_again_next_cycle(poller):
    poller["scoreboards"] = {"nba": [_game("G1", home=100, away=97)]}
    poller["add"](3, game="G1")

    poller["run_cycle"]()
    poller["run_cycle"]()

    assert len(poller["pushes"]) == 3


def test_finished_game_expires_alarms_without_firing(poller):
    poller["scoreboards"] = {"nba": [_game("G1", state="post", home=130, away=100)]}
    poller["add"](2, game="G1")

    poller["run_cycle"]()

    assert poller["pushes"] == []
    assert poller["active_count"]() == 0


def test_stale_and_future_alarms_are_not_fetched(poller):
    poller["add"](1, game="OLD", date=_eastern(-3))     # game was days ago
    poller["add"](1, game="NEXT", date=_eastern(+2))    # game is in two days

    poller["run_cycle"]()

    assert poller["fetches"] == []                      # nothing to watch today
    assert poller["active_count"](game_id="OLD") == 0   # expired
    assert poller["active_count"](game_id="NEXT") == 1  # waits for its day


def test_one_boxscore_fetch_per_game_for_player_alarms(poller):
    poller["scoreboards"] = {"nba": [_game("G1"), _game("G2")]}
    poller["add"](30, game="G1", condition="points", threshold=40)
    poller["add"](5, game="G2", condition="points", threshold=40)

    poller["run_cycle"]()

    assert sorted(poller["summary_fetches"]) == ["G1", "G2"]


# ── A new alarm wakes a sleeping poller ─────────────────────────────────────

_REAL_POLLER_SLEEP = alarm_poller._poller_sleep


def test_alarm_set_mid_game_fires_without_waiting_out_the_long_sleep(poller, monkeypatch):
    """With no alarm to watch the poller sleeps until shortly before the next
    game, up to an hour. An alarm set during a live game must not wait for it:
    on 2026-12-06 a Q4 alarm set at the end of Q3 never rang."""
    monkeypatch.setattr(alarm_poller, "_poller_sleep", _REAL_POLLER_SLEEP)
    next_game = datetime.now(UTC) + timedelta(hours=3)
    monkeypatch.setattr(alarm_poller, "next_game_start", lambda leagues=None: next_game)
    # Q4 under way, gap 18, alarm "gap <= 20 from Q4".
    poller["scoreboards"] = {"winner_league": [_game("G1", period=4, home=72, away=54)]}

    async def scenario():
        task = asyncio.create_task(alarm_poller._alarm_poller())
        await asyncio.sleep(0.3)                   # first cycle: nothing to watch
        assert poller["pushes"] == []
        poller["add"](game="G1", league="winner_league", threshold=20)
        alarm_poller._wake_alarm_poller()                  # what the endpoints now do
        for _ in range(100):
            if poller["pushes"]:
                break
            await asyncio.sleep(0.05)
        task.cancel()

    asyncio.run(scenario())

    assert len(poller["pushes"]) == 1


def test_wake_from_another_thread_ends_the_sleep():
    """/set_alarm is a plain def, so FastAPI runs it on a worker thread."""
    import threading

    async def scenario():
        loop = asyncio.get_running_loop()
        alarm_poller._poller_loop, alarm_poller._poller_wake = loop, asyncio.Event()
        start = loop.time()
        threading.Timer(0.05, alarm_poller._wake_alarm_poller).start()
        await _REAL_POLLER_SLEEP(3600)
        return loop.time() - start

    try:
        assert asyncio.run(scenario()) < 5
    finally:
        alarm_poller._poller_loop, alarm_poller._poller_wake = None, None


def test_wake_before_the_poller_starts_is_a_no_op(monkeypatch):
    monkeypatch.setattr(alarm_poller, "_poller_loop", None)
    monkeypatch.setattr(alarm_poller, "_poller_wake", None)
    alarm_poller._wake_alarm_poller()          # must not raise


def _alarm_endpoints_env(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    db._Base.metadata.create_all(engine)
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(alarms, "_league_for_alarm", lambda *a: "winner_league")
    monkeypatch.setattr(alarms, "_resolve_monitor_game_id", lambda gid, *a: gid)
    monkeypatch.setattr(monitor, "start_radar_job", lambda: None)
    wakes = []
    monkeypatch.setattr(alarms, "_wake_alarm_poller", lambda: wakes.append(1))
    return wakes


def test_start_alarm_wakes_the_poller(monkeypatch):
    wakes = _alarm_endpoints_env(monkeypatch)
    asyncio.run(alarms.start_alarm(alarms.AlarmRequest(
        game_id="G1", game_name="JER at HER", max_diff=20, start_quarter=4,
        push_token="tok")))
    assert wakes == [1]


def test_start_player_alarm_wakes_the_poller(monkeypatch):
    wakes = _alarm_endpoints_env(monkeypatch)
    asyncio.run(alarms.start_player_alarm(alarms.PlayerAlarmRequest(
        game_id="G1", game_name="JER at HER", player_id="P1", player_name="Player",
        push_token="tok")))
    assert wakes == [1]


def test_set_alarm_wakes_the_poller(monkeypatch):
    wakes = _alarm_endpoints_env(monkeypatch)
    alarms.set_alarm(alarms.SetAlarmRequest(
        user_token="tok", target_id="G1", condition_type="score_diff", threshold=20))
    assert wakes == [1]
