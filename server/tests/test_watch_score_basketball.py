"""Characterization tests for the basketball Watch Score (watch_score.py).

The score is a hand-tuned model, so these tests pin today's numbers for a set
of synthetic games: refactors of the scoring code must keep every value
identical. A few behavioral checks sit on top (a close game beats a blowout,
overtime and buzzer-beaters lift the score, the result stays within 1-10).

Nothing here touches the network: the play-by-play path is fed synthetic
plays through a patched _extract_scoring_plays, and the stage path gets a
365scores-shaped game dict.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import watch_score as ws  # noqa: E402

NBA_PERIOD = 720
FIBA_PERIOD = 600


# ── Synthetic games ──────────────────────────────────────────────────────────

def _game(script, period_len: int = NBA_PERIOD) -> list[ws.ScoringPlay]:
    """script rows: (period, clock_seconds_remaining, team "1"/"2", points[, text])."""
    plays, home, away = [], 0, 0
    for period, clock, team, pts, *text in script:
        if team == "1":
            home += pts
        else:
            away += pts
        plays.append(ws.ScoringPlay(
            period=period, clock_seconds=float(clock),
            game_seconds=ws._game_elapsed(period, float(clock), period_len),
            home_score=home, away_score=away, diff=home - away,
            team_id=team, score_value=pts, text=text[0] if text else "Jump shot",
        ))
    return plays


def close_game() -> list[ws.ScoringPlay]:
    """Back-and-forth all night: the teams trade baskets and the lead keeps flipping."""
    script = []
    for q in range(1, 5):
        for i in range(12):
            team = "1" if (i + q) % 2 == 0 else "2"
            script.append((q, 720 - (i + 1) * 55, team, 3 if i % 5 == 0 else 2))
    return _game(script)


def blowout() -> list[ws.ScoringPlay]:
    """Home pulls away early and wins by 30+."""
    script = []
    for q in range(1, 5):
        for i in range(12):
            team = "2" if i % 3 == 0 else "1"
            script.append((q, 720 - (i + 1) * 55, team, 3 if team == "1" and i % 2 else 2))
    return _game(script)


def comeback() -> list[ws.ScoringPlay]:
    """Away leads by double digits into the 4th; home storms back and wins late."""
    script = []
    for q in range(1, 4):
        for i in range(12):
            team = "1" if i % 3 == 0 else "2"
            script.append((q, 720 - (i + 1) * 55, team, 2))
    for i in range(16):
        team = "2" if i in (3, 9) else "1"
        script.append((4, 700 - i * 42, team, 3 if team == "1" and i % 2 else 2))
    return _game(script)


def overtime_game() -> list[ws.ScoringPlay]:
    """Close regulation that ends tied, then five minutes of overtime."""
    plays = close_game()
    tied = [(p.period, p.clock_seconds, p.team_id, p.score_value) for p in plays]
    h, a = plays[-1].home_score, plays[-1].away_score
    if h != a:  # tie it at the horn
        tied.append((4, 1, "2" if h > a else "1", abs(h - a)))
    tied += [(5, 280, "1", 2), (5, 240, "2", 3), (5, 180, "1", 2), (5, 90, "2", 2), (5, 20, "1", 3)]
    return _game(tied)


def buzzer_beater() -> list[ws.ScoringPlay]:
    """Away leads by one with a second left; home hits a three at the buzzer."""
    plays = close_game()
    script = [(p.period, p.clock_seconds, p.team_id, p.score_value) for p in plays]
    h, a = plays[-1].home_score, plays[-1].away_score
    script.append((4, 8, "2", h - a + 1))      # away goes up by one
    script.append((4, 1, "1", 3))              # home wins it at the horn
    return _game(script)


def free_throw_fest() -> list[ws.ScoringPlay]:
    """Close game where a third of the scoring comes from the line."""
    script = []
    for q in range(1, 5):
        for i in range(12):
            team = "1" if (i + q) % 2 == 0 else "2"
            ft = i % 3 == 0
            script.append((q, 720 - (i + 1) * 55, team, 1 if ft else 2,
                           "Free Throw 1 of 2" if ft else "Layup"))
    return _game(script)


def seeded_game(seed: int, home_bias: float, plays_per_q: int = 26) -> list[ws.ScoringPlay]:
    """NBA-like game (~100 points a side) from a fixed seed. Uses only
    Random.random(), whose sequence Python guarantees across versions."""
    import random
    rng = random.Random(seed)
    script = []
    for q in range(1, 5):
        clock = 720.0
        for _ in range(plays_per_q):
            clock = max(0.0, clock - (6 + rng.random() * 30))
            team = "1" if rng.random() < home_bias else "2"
            r = rng.random()
            pts, text = (1, "Free Throw 1 of 2") if r < 0.12 else (3, "3PT Jump Shot") if r < 0.47 else (2, "Layup")
            script.append((q, round(clock, 1), team, pts, text))
    return _game(script)


SCENARIOS = {
    # seeded games, one per blowout-dampener level (multiplier in the name)
    "seeded_tie_1.00": lambda: seeded_game(1, 0.53),
    "seeded_close_1.00": lambda: seeded_game(8, 0.50),
    "seeded_0.85": lambda: seeded_game(8, 0.53),
    "seeded_0.70": lambda: seeded_game(3, 0.53),
    "seeded_0.70_ft_penalty": lambda: seeded_game(1, 0.56),
    "seeded_0.55": lambda: seeded_game(11, 0.53),
    "seeded_rout_0.40": lambda: seeded_game(9, 0.50),
    "close": close_game,
    "blowout": blowout,
    "comeback": comeback,
    "overtime": overtime_game,
    "buzzer": buzzer_beater,
    "free_throws": free_throw_fest,
}


def _pbp_result(monkeypatch, plays: list[ws.ScoringPlay], period_len: int = NBA_PERIOD):
    team_info = {"home_id": "1", "away_id": "2", "home_abbr": "HOM", "away_abbr": "AWY"}
    monkeypatch.setattr(ws, "_extract_scoring_plays", lambda messages, game: (plays, team_info))
    return ws._score_from_pbp([], {}, period_len)


def _stage_game(quarters: list[tuple[int, int]], names: list[str] | None = None) -> dict:
    names = names or ["Q1", "Q2", "Q3", "Q4", "OT1", "OT2"][:len(quarters)]
    return {
        "homeCompetitor": {"id": 0, "name": "Home Club", "symbolicName": "HOM"},
        "awayCompetitor": {"id": 0, "name": "Away Club", "symbolicName": "AWY"},
        "stages": [{"name": n, "homeCompetitorScore": h, "awayCompetitorScore": a}
                   for n, (h, a) in zip(names, quarters, strict=True)],
    }


STAGE_GAMES = {
    "tight": [(20, 21), (19, 18), (22, 22), (18, 17)],
    "rout": [(28, 15), (25, 14), (24, 18), (20, 16)],
    "ot": [(20, 20), (18, 19), (21, 20), (17, 17), (9, 7)],
    "late_collapse": [(25, 15), (22, 14), (14, 24), (15, 26)],
}


# ── Pinned values (computed from the code as of this commit) ─────────────────

PBP_EXPECTED = {
    # name: (score, tension, flow, clutch, buzzer_beater, overtime, blowout_multiplier)
    "blowout": (1.0, 2.5, 0.2, 0.0, False, False, 0.4),  # 80-32
    "buzzer": (9.5, 6.2, 0.2, 8.8, True, False, 1.0),  # 57-55
    "close": (5.8, 6.2, 0.2, 7.8, False, False, 1.0),  # 54-54
    "comeback": (2.9, 5.2, 1.5, 3.9, False, False, 0.55),  # 58-52
    "free_throws": (5.3, 6.3, 0.1, 6.3, False, False, 1.0),  # 40-40
    "overtime": (8.5, 6.2, 0.2, 9.2, False, True, 1.0),  # 61-59
    "seeded_0.55": (3.5, 4.7, 9.4, 1.0, False, False, 0.55),  # 122-111
    "seeded_0.70": (6.1, 6.4, 9.6, 7.1, False, False, 0.7),  # 116-113
    "seeded_0.70_ft_penalty": (4.1, 5.6, 8.6, 0.0, False, False, 0.7),  # 121-101
    "seeded_0.85": (4.6, 3.6, 9.4, 0.8, False, False, 0.85),  # 123-112
    "seeded_close_1.00": (8.3, 8.0, 9.4, 6.3, False, False, 1.0),  # 116-119
    "seeded_rout_0.40": (2.2, 2.1, 9.4, 0.0, False, False, 0.4),  # 137-93
    "seeded_tie_1.00": (9.0, 8.9, 8.4, 8.9, False, False, 1.0),  # 111-111
}

SUBSCORES_EXPECTED = {
    # name: (tension, flow, clutch, blowout_multiplier) at full precision
    "blowout": (2.546176470588235, 0.25, 0.0, 0.4),
    "buzzer": (6.178823529411765, 0.25, 8.825, 1.0),
    "close": (6.178823529411765, 0.25, 7.834999999999999, 1.0),
    "comeback": (5.243676470588236, 1.5, 3.875833333333333, 0.55),
    "free_throws": (6.272499999999999, 0.09000000000000001, 6.334999999999999, 1.0),
    "overtime": (6.192874999999999, 0.25, 9.185, 1.0),
    "seeded_0.55": (4.681764705882353, 9.4209750773149, 0.96, 0.55),
    "seeded_0.70": (6.384558823529412, 9.594929652243163, 7.084999999999999, 0.7),
    "seeded_0.70_ft_penalty": (5.615882352941176, 8.625128922450896, 0.0, 0.7),
    "seeded_0.85": (3.6455882352941176, 9.448288973384031, 0.8400000000000001, 0.85),
    "seeded_close_1.00": (7.971617647058824, 9.448288973384031, 6.3, 1.0),
    "seeded_rout_0.40": (2.0999999999999996, 9.360113283391193, 0.0, 0.4),
    "seeded_tie_1.00": (8.855294117647059, 8.351715460912434, 8.945, 1.0),
}

STAGES_EXPECTED = {
    # name: (score, tension, flow, clutch, overtime)
    "late_collapse": (7.6, 4.6, 9.3, 8.2, False),
    "ot": (10.0, 9.7, 9.1, 10.0, True),
    "rout": (2.6, 0.0, 9.1, 0.0, False),
    "tight": (9.7, 9.7, 8.6, 10.0, False),
}


@pytest.mark.parametrize("name", sorted(SCENARIOS))
def test_pbp_scores_are_pinned(monkeypatch, name):
    r = _pbp_result(monkeypatch, SCENARIOS[name]())
    got = (r.score, r.tension_score, r.flow_score, r.clutch_score,
           r.buzzer_beater, r.overtime, r.details["blowout_multiplier"])
    assert got == PBP_EXPECTED[name]


@pytest.mark.parametrize("name", sorted(SCENARIOS))
def test_category_subscores_are_pinned(name):
    plays = SCENARIOS[name]()
    got = (ws._calc_tension(plays)[0], ws._calc_flow(plays)[0],
           ws._calc_clutch(plays)[0], ws._blowout_multiplier(plays))
    assert got == pytest.approx(SUBSCORES_EXPECTED[name], abs=1e-12)


@pytest.mark.parametrize("name", sorted(STAGE_GAMES))
def test_stage_fallback_scores_are_pinned(name):
    r = ws._score_from_stages_only(_stage_game(STAGE_GAMES[name]), FIBA_PERIOD)
    got = (r.score, r.tension_score, r.flow_score, r.clutch_score, r.overtime)
    assert got == STAGES_EXPECTED[name]


# ── Behavior ─────────────────────────────────────────────────────────────────

def test_close_game_beats_blowout(monkeypatch):
    close = _pbp_result(monkeypatch, close_game())
    rout = _pbp_result(monkeypatch, blowout())
    assert close.score > rout.score
    assert rout.details["blowout_multiplier"] < 1.0


def test_overtime_floor_and_buzzer_beater_floor(monkeypatch):
    ot = _pbp_result(monkeypatch, overtime_game())
    assert ot.overtime and ot.score >= 8.5
    bb = _pbp_result(monkeypatch, buzzer_beater())
    assert bb.buzzer_beater and bb.score >= 9.5


@pytest.mark.parametrize("name", sorted(SCENARIOS))
def test_score_stays_in_range(monkeypatch, name):
    r = _pbp_result(monkeypatch, SCENARIOS[name]())
    assert 1.0 <= r.score <= 10.0


def test_too_few_plays_gives_no_score(monkeypatch):
    assert _pbp_result(monkeypatch, close_game()[:9]) is None


def test_stage_fallback_needs_stages():
    assert ws._score_from_stages_only(_stage_game([]), FIBA_PERIOD) is None


def test_fiba_leagues_use_ten_minute_periods():
    assert ws._period_length_for_league("euroleague") == FIBA_PERIOD
    assert ws._period_length_for_league("nba") == NBA_PERIOD
