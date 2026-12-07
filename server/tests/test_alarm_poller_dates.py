"""An alarm follows its game, not a calendar day.

Clients send `game_date` as their own calendar day (Eastern, UTC or local), so
one game can carry two different dates. Production alarms dated a day ahead of
Eastern never rang, and correctly dated ones were expired at 05:00 UTC while
their game was still live. These tests run the real adapter, /start-alarm and
the poller; only the clock, the 365scores payload and FCM are faked.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, UTC
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

import db
import alarm_poller
from routers import alarms
import monitor
import score365_adapter as s365

NBA = s365.COMPETITION_IDS["nba"]
EUROLEAGUE = s365.COMPETITION_IDS["euroleague"]

TIP_2200_ET = "2026-11-26T03:00:00+00:00"   # Nov 25, 22:00 Eastern
TIP_1930_ET = "2026-11-28T00:30:00+00:00"   # Nov 27, 19:30 Eastern


class _Clock(datetime):
    frozen: datetime | None = None

    @classmethod
    def now(cls, tz=None):
        return cls.frozen


class _StopPoller(BaseException):
    """Raised from the poller's sleep to end the loop after one cycle."""


def _raw_game(gid, tip, *, gap=2, group=3, text="Q4", clock="03:00"):
    """One 365scores game. statusGroup: 2=pre, 3=live, 4=post."""
    return {
        "id": gid, "startTime": tip, "statusGroup": group, "statusText": text,
        "gameTimeDisplay": clock,
        "homeCompetitor": {"id": gid * 10, "name": "Home", "score": 100 + gap},
        "awayCompetitor": {"id": gid * 10 + 1, "name": "Away", "score": 100},
    }


@pytest.fixture
def world(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                           poolclass=StaticPool)
    db._Base.metadata.create_all(engine)
    monkeypatch.setattr(db, "engine", engine)
    for mod in (alarm_poller, monitor, s365):
        monkeypatch.setattr(mod, "datetime", _Clock)
    monkeypatch.setattr(monitor, "_FIRED_ALERTS", set())
    monkeypatch.setattr(monitor, "_DB_CHECK_FIRED_FN", None)
    monkeypatch.setattr(monitor, "_DB_PERSIST_FIRED_FN", None)
    monkeypatch.setattr(monitor, "_games_cache", [])
    monkeypatch.setattr(monitor, "_check_game_schema", lambda events: None)
    monkeypatch.setattr(monitor, "start_radar_job", lambda: None)
    monkeypatch.setattr(alarm_poller, "next_game_start", lambda leagues=None: None)

    pushes, windows, sleeps, summaries = [], {}, [], {}
    monkeypatch.setattr(alarm_poller, "_send_push_notification", lambda **kw: pushes.append(kw))
    monkeypatch.setattr(alarm_poller, "_fetch_game_summary", summaries.get)
    monkeypatch.setattr(s365, "_fetch_competition_window",
                        lambda cid: list(windows.get(cid, [])))

    async def stop_after_cycle(seconds):
        sleeps.append(seconds)
        raise _StopPoller

    monkeypatch.setattr(alarm_poller, "_poller_sleep", stop_after_cycle)

    def now(iso):
        _Clock.frozen = datetime.fromisoformat(iso).replace(tzinfo=UTC)
        monkeypatch.setattr(monitor, "_games_cache", [])

    def arm(gid, day, *, max_diff=5, start_quarter=4, league="nba", token="tok"):
        asyncio.run(alarms.start_alarm(alarms.AlarmRequest(
            game_id=f"s365-{gid}", game_name="A at B", max_diff=max_diff,
            start_quarter=start_quarter, push_token=token, league=league,
            game_date=day)))

    def arm_player(gid, day, *, condition="pts_goal", pts=30, token="tok"):
        asyncio.run(alarms.start_player_alarm(alarms.PlayerAlarmRequest(
            game_id=f"s365-{gid}", game_name="A at B", player_id="P1",
            player_name="Player", push_token=token, condition=condition,
            pts_threshold=pts, league="nba", game_date=day)))

    def stats(gid, **values):
        names = ["PTS", "REB", "AST", "STL", "BLK"]
        summaries[str(gid)] = {"boxscore": {"players": [{"statistics": [{
            "names": names,
            "athletes": [{"athlete": {"id": "P1"},
                          "stats": [str(values.get(n, 0)) for n in names]}],
        }]}]}}

    def poll():
        with pytest.raises(_StopPoller):
            asyncio.run(alarm_poller._alarm_poller())

    def active():
        with Session(engine) as session:
            return session.query(db.Alarm).filter(db.Alarm.is_active.is_(True)).count()

    return SimpleNamespace(now=now, arm=arm, arm_player=arm_player, stats=stats,
                           poll=poll, active=active, pushes=pushes,
                           windows=windows, sleeps=sleeps)


# ── The client's calendar day must not matter ───────────────────────────────

@pytest.mark.parametrize("day", ["20261125", "20261126"], ids=["eastern", "utc_or_local"])
def test_late_game_rings_whichever_day_the_client_sent(world, day):
    # Production: SA @ POR, one game stored under both days; only one ever rang.
    world.now("2026-11-25T22:00:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, group=2, text="Scheduled")]
    world.arm(1, day)
    world.now("2026-11-26T04:45:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET)]
    world.poll()
    assert len(world.pushes) == 1
    assert world.active() == 0


def test_evening_game_dated_a_day_ahead_rings(world):
    # Production: MIA at NY, gap <= 25 from Q1 (practically always true), dated
    # Nov 28 for a Nov 27 Eastern game. Expired at 05:00 UTC without ringing.
    world.now("2026-11-27T15:52:00")
    tomorrow = _raw_game(9, "2026-11-29T00:30:00+00:00", group=2, text="Scheduled")
    world.windows[NBA] = [_raw_game(1, TIP_1930_ET, group=2, text="Scheduled"), tomorrow]
    world.arm(1, "20261128", max_diff=25, start_quarter=1)
    world.now("2026-11-28T00:45:00")
    world.windows[NBA] = [_raw_game(1, TIP_1930_ET, text="Q1"), tomorrow]
    world.poll()
    assert len(world.pushes) == 1


# ── Midnight Eastern must not end a live game ───────────────────────────────

def test_live_game_survives_the_eastern_midnight(world):
    # Production: GS @ POR "last 5 minutes" alarm, correct date, expired 05:00:12 UTC.
    world.now("2026-11-26T04:59:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, gap=15)]
    world.arm(1, "20261125", start_quarter=5, max_diff=10)
    world.now("2026-11-26T05:00:12")
    world.poll()
    assert world.active() == 1

    world.now("2026-11-26T05:20:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, gap=2)]
    world.poll()
    assert len(world.pushes) == 1


# ── "Not in the feed" means unknown, not finished ───────────────────────────

def test_game_missing_from_a_partial_feed_keeps_the_alarm(world):
    # e.g. /games/current/ failed while /games/results/ answered.
    world.now("2026-11-26T04:40:00")
    other = _raw_game(2, "2026-11-26T01:00:00+00:00", group=4, text="Final")
    world.windows[NBA] = [other]
    world.arm(1, "20261125")
    world.poll()
    assert world.active() == 1

    world.windows[NBA] = [_raw_game(1, TIP_2200_ET), other]
    world.poll()
    assert len(world.pushes) == 1


def test_alarm_whose_game_never_appears_is_eventually_dropped(world):
    world.now("2026-11-25T22:00:00")
    world.arm(404, "20261125")
    world.now("2026-11-27T06:00:00")      # two Eastern days later
    world.poll()
    assert world.active() == 0
    assert world.pushes == []


# ── Endings ─────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("day", ["20261125", "20261126"], ids=["eastern", "utc_or_local"])
def test_finished_game_expires_the_alarm_without_ringing(world, day):
    world.now("2026-11-26T04:40:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, gap=15)]
    world.arm(1, day)
    world.now("2026-11-26T05:40:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, gap=2, group=4, text="Final")]
    world.poll()
    assert world.pushes == []
    assert world.active() == 0


def test_milestone_reached_as_the_game_ends_still_rings(world):
    world.now("2026-11-26T05:30:00")      # 2.5 h after tip-off
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, group=4, text="Final")]
    world.stats(1, PTS=31)
    world.arm_player(1, "20261125", pts=30)
    world.poll()
    assert len(world.pushes) == 1


def test_milestone_from_a_long_finished_game_does_not_ring(world):
    # e.g. the server was down overnight: nobody wants a 9-hour-old wake-up.
    world.now("2026-11-26T04:00:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, text="Q2")]
    world.arm_player(1, "20261125", pts=30)
    world.now("2026-11-26T12:00:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, group=4, text="Final")]
    world.stats(1, PTS=44)
    world.poll()
    assert world.pushes == []
    assert world.active() == 0


def test_unmet_triple_double_expires_when_the_game_ends(world):
    world.now("2026-11-26T05:30:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, group=4, text="Final")]
    world.stats(1, PTS=20, REB=3, AST=2)
    world.arm_player(1, "20261125", condition="triple_double")
    world.poll()
    assert world.pushes == []
    assert world.active() == 0


# ── Games that haven't started ──────────────────────────────────────────────

def test_upcoming_game_waits(world):
    world.now("2026-11-25T22:00:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, gap=0, group=2, text="Scheduled")]
    world.arm(1, "20261126", max_diff=25, start_quarter=1)
    world.poll()
    assert world.pushes == []
    assert world.active() == 1


# ── Loop behavior ───────────────────────────────────────────────────────────

def test_polls_every_minute_while_an_alarm_is_watched(world):
    world.now("2026-11-26T03:30:00")
    world.windows[NBA] = [_raw_game(1, TIP_2200_ET, gap=15, text="Q1")]
    world.arm(1, "20261126")
    world.poll()
    assert world.sleeps == [60]


def test_one_league_failing_does_not_affect_another(world, monkeypatch):
    world.now("2026-11-25T19:40:00")
    tip = "2026-11-25T18:00:00+00:00"
    world.windows[EUROLEAGUE] = [_raw_game(5, tip)]
    world.arm(1, "20261125", token="nba-user")
    world.arm(5, "20261125", league="euroleague", token="el-user")

    def window(cid):
        if cid == NBA:
            raise RuntimeError("365scores down")
        return list(world.windows.get(cid, []))

    monkeypatch.setattr(s365, "_fetch_competition_window", window)
    world.poll()
    assert [p["push_token"] for p in world.pushes] == ["el-user"]
    assert world.active() == 1            # the NBA alarm is still waiting
