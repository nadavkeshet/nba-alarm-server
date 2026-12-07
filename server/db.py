"""Database layer: the SQLAlchemy engine, every ORM model, and schema setup.

`engine` is None when DATABASE_URL is unset (local runs without a database);
callers check for that. Read it as `db.engine` at call time, not with
`from db import engine`, so tests can point it at a throwaway database.

_init_db() creates missing tables and applies the additive ALTER TABLE
migrations on every start; see tests/test_postgres_schema.py.
"""
import logging
import os
import secrets
from datetime import datetime, UTC
from pathlib import Path

from sqlalchemy import Boolean, Column, DateTime, Float, Integer, String, create_engine, text
from sqlalchemy import JSON as _SA_JSON
from sqlalchemy.dialects.postgresql import JSONB as _PG_JSONB
from sqlalchemy.orm import DeclarativeBase, Session

log = logging.getLogger("nba_monitor")


_raw_db_url = os.environ.get("DATABASE_URL", "")
# Pin the driver explicitly: SQLAlchemy 2.1 changed the default for bare
# postgresql:// from psycopg2 to psycopg (v3), which isn't installed.
# Railway may also hand out the legacy postgres:// scheme.
DATABASE_URL = ""
for _scheme in ("postgres://", "postgresql://"):
    if _raw_db_url.startswith(_scheme):
        DATABASE_URL = "postgresql+psycopg2://" + _raw_db_url[len(_scheme):]
        break
else:
    DATABASE_URL = _raw_db_url

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    pool_size=10,       # base connections kept open
    max_overflow=20,    # extra connections allowed under burst load (total: 30)
) if DATABASE_URL else None


class _Base(DeclarativeBase):
    pass


class Alarm(_Base):
    """One-shot alarms (game / per-game player). Deactivated after firing."""
    __tablename__ = "alarms"

    id             = Column(Integer, primary_key=True, index=True)
    user_token     = Column(String,  nullable=False)
    target_id      = Column(String,  nullable=False)
    target_name    = Column(String,  nullable=True)
    condition_type = Column(String,  nullable=False)   # "points" | "score_diff" | "triple_double"
    threshold      = Column(Integer, nullable=False)
    start_quarter  = Column(Integer, nullable=True)
    # game_id / game_name: for player alarms these differ from target_id/target_name.
    # Stored so monitoring threads can be restarted after a server restart.
    game_id        = Column(String,  nullable=True)
    game_name      = Column(String,  nullable=True)
    home_team_id   = Column(String,  nullable=True)
    away_team_id   = Column(String,  nullable=True)
    league         = Column(String,  nullable=True, default="nba")  # nba|euroleague|eurocup|bcl|winner_league
    alert_type       = Column(String,  nullable=True, default="alarm")
    notify_at_start  = Column(Boolean, default=False, nullable=False)
    game_date        = Column(String,  nullable=True)   # "YYYYMMDD" — None means today
    is_active        = Column(Boolean, default=True, nullable=False)
    created_at     = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class FavoritePlayerDB(_Base):
    """Persistent favorite player — stays active across restarts."""
    __tablename__ = "favorites"

    id            = Column(Integer, primary_key=True, index=True)
    user_token    = Column(String,  nullable=False, index=True)
    target_id     = Column(String,  nullable=False)   # player id
    target_name   = Column(String,  nullable=True)
    team_name     = Column(String,  nullable=True)
    team_id       = Column(String,  nullable=True)
    league        = Column(String,  nullable=True, default='nba')   # nba|euroleague|eurocup|bcl|winner_league
    total_pts     = Column(Integer, nullable=True)    # None = condition disabled
    early_pts     = Column(Integer, nullable=True)
    early_pts_q   = Column(Integer, nullable=True)
    td_watch        = Column(Boolean, default=False, nullable=False)
    alert_type      = Column(String,  nullable=True, default='silent')
    broadcast_only  = Column(Boolean, default=False, nullable=False)
    skip_euroleague_evening = Column(Boolean, default=False, nullable=False)
    paused          = Column(Boolean, default=False, nullable=False)
    alt_team_ids    = Column(String,  nullable=True)   # comma-sep alternate provider ids
    created_at      = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class FavoriteTeamDB(_Base):
    """Persistent favorite team — stays active across restarts."""
    __tablename__ = "favorite_teams"

    id            = Column(Integer, primary_key=True, index=True)
    user_token    = Column(String,  nullable=False, index=True)
    team_id       = Column(String,  nullable=False)
    team_name     = Column(String,  nullable=True)
    league        = Column(String,  nullable=True, default='nba')   # nba|euroleague|eurocup|bcl|winner_league
    score_gap        = Column(Integer, nullable=True)    # max_diff
    start_quarter    = Column(Integer, nullable=True)
    alert_type       = Column(String,  nullable=True, default='silent')
    broadcast_only   = Column(Boolean, default=False, nullable=False)
    skip_euroleague_evening = Column(Boolean, default=False, nullable=False)
    notify_at_start  = Column(Boolean, default=False, nullable=False)
    paused           = Column(Boolean, default=False, nullable=False)
    alt_team_ids     = Column(String,  nullable=True)   # comma-sep other provider ids
    created_at       = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class FavoriteLeagueDB(_Base):
    """Followed basketball league — applies the SAME alert criteria as a favorite
    team to EVERY game in the league. Survives restarts. The radar evaluates each
    game in a followed league against these criteria when no favorite-team config
    overrides it."""
    __tablename__ = "favorite_leagues"

    id            = Column(Integer, primary_key=True, index=True)
    user_token    = Column(String,  nullable=False, index=True)
    league        = Column(String,  nullable=False)   # nba|euroleague|... slug
    score_gap        = Column(Integer, nullable=True)   # max_diff
    start_quarter    = Column(Integer, nullable=True)
    alert_type       = Column(String,  nullable=True, default='silent')
    notify_at_start  = Column(Boolean, default=False, nullable=False)
    paused           = Column(Boolean, default=False, nullable=False)
    created_at       = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class FiredAlertDB(_Base):
    """
    Persisted record of every radar/favorite alert fired today.
    Hydrated into _FIRED_ALERTS on startup so server restarts during a game
    don't cause duplicate wake-ups.  Rows older than today are deleted at startup.
    """
    __tablename__ = "fired_alerts"

    key      = Column(String,                primary_key=True)
    fired_at = Column(DateTime(timezone=True), nullable=False)


class NotificationHistoryDB(_Base):
    """Every notification sent to a user, for Trophy Room display."""
    __tablename__ = "notification_history"

    id        = Column(Integer, primary_key=True, autoincrement=True)
    user_token = Column(String, nullable=False, index=True)
    title     = Column(String, nullable=False)
    body      = Column(String, nullable=False)
    sent_at   = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class UserPreferenceDB(_Base):
    """Global radar + historical mode settings, keyed by push token."""
    __tablename__ = "user_preferences"

    user_token              = Column(String,  primary_key=True)
    radar_enabled           = Column(Boolean, default=False,   nullable=False)
    radar_gap               = Column(Integer, default=5,       nullable=False)
    radar_start_q           = Column(Integer, default=4,       nullable=False)
    # Comma-separated list of league keys the radar should scan for this user.
    # Empty/null means "nba" (backwards compat).
    radar_leagues           = Column(String,  default="nba",   nullable=False)
    historical_mode_enabled = Column(Boolean, default=False,   nullable=False)
    alert_type              = Column(String,  default="silent", nullable=False)  # radar
    hist_alert_type         = Column(String,  default="silent", nullable=False)  # historical
    hist_scoring_40_half    = Column(Boolean, default=False,   nullable=False)
    hist_threes_11          = Column(Boolean, default=False,   nullable=False)
    hist_quad_double        = Column(Boolean, default=False,   nullable=False)
    sound_channel           = Column(String,  default="classic_alarm", nullable=False)
    language                = Column(String,  default="en", nullable=False)
    created_at              = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


# ── v3 Soccer ORM ──────────────────────────────────────────────────────────────

_JSONB = _PG_JSONB if engine is not None and "postgres" in str(engine.url).lower() else _SA_JSON


class SoccerAlarmDB(_Base):
    """Soccer alarm. Most types are event-driven; drama_radar is Drama-Engine-driven (P3)."""
    __tablename__ = "soccer_alarms"

    id              = Column(Integer, primary_key=True, index=True)
    user_token      = Column(String,  nullable=False, index=True)
    alarm_type      = Column(String,  nullable=False)   # match | late_drama | knockout_et | comeback | hat_trick | red_card | big_chance | penalty | drama_radar
    match_id        = Column(String,  nullable=True)    # canonical id ('bsd-372'); nullable for radar-type
    match_name      = Column(String,  nullable=True)    # human-readable "Home vs Away"
    competition_id  = Column(String,  nullable=True)    # slug
    player_id       = Column(String,  nullable=True)
    threshold       = Column(Float,   nullable=True)    # SQL column type is REAL (see migrations/001_soccer_schema.sql)
    config          = Column(_JSONB,  nullable=False, default=dict)
    alert_type      = Column(String,  nullable=False, default="alarm")
    is_active       = Column(Boolean, nullable=False, default=True)
    created_at      = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
    fired_at        = Column(DateTime(timezone=True), nullable=True)


class SoccerFavoritePlayerDB(_Base):
    """Persistent soccer favorite player (e.g. hat-trick watch)."""
    __tablename__ = "soccer_favorites"

    user_token   = Column(String, primary_key=True)
    player_id    = Column(String, primary_key=True)
    player_name  = Column(String, nullable=True)
    team_id      = Column(String, nullable=True)
    # Alternate team ids tracked for this player beyond the primary club — most
    # importantly the player's NATIONAL TEAM, so favoriting e.g. Mbappé surfaces
    # France's games too. Comma-separated; the list endpoint folds them into
    # `team_ids` which the feed matches against.
    alt_team_ids = Column(String, nullable=True)
    config       = Column(_JSONB, nullable=False, default=dict)
    alert_type   = Column(String, nullable=False, default="alarm")
    paused       = Column(Boolean, nullable=False, default=False)
    created_at   = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class SoccerFavoriteTeamDB(_Base):
    """Persistent soccer favorite team (drives team-scoped drama alerts)."""
    __tablename__ = "soccer_favorite_teams"

    user_token        = Column(String,  primary_key=True)
    team_id           = Column(String,  primary_key=True)
    team_name         = Column(String,  nullable=True)
    competition_id    = Column(String,  nullable=True)
    alt_team_ids      = Column(String,  nullable=True)   # comma-sep other provider ids
    competitions      = Column(String,  nullable=True)   # comma-sep all leagues
    drama_threshold   = Column(Float,   nullable=False, default=7.0)
    alert_type        = Column(String,  nullable=False, default="alarm")
    paused            = Column(Boolean, nullable=False, default=False)
    notify_at_kickoff = Column(Boolean, nullable=False, default=False)
    # Full per-match criteria (drama_radar/late_drama/match_moments/card_penalty/
    # sensation), same shape as a per-match alarm config. When present the monitor
    # applies ALL enabled criteria to the team's matches; when null it falls back
    # to the legacy drama_threshold + notify_at_kickoff behavior.
    config            = Column(_JSONB,  nullable=True)
    created_at        = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class SoccerFavoriteCompetitionDB(_Base):
    """Persistent followed soccer competition. Applies the same alert criteria as
    a favorite team to EVERY live match in the competition: a drama-radar alert
    (score.total >= drama_threshold) and, when notify_at_kickoff, a kickoff alert.
    alert_type='silent' (the default / "Just Follow") = display-only, no alerts."""
    __tablename__ = "soccer_favorite_competitions"

    user_token        = Column(String,  primary_key=True)
    competition_id    = Column(String,  primary_key=True)
    drama_threshold   = Column(Float,   nullable=False, default=7.0)
    alert_type        = Column(String,  nullable=True, default="silent")
    notify_at_kickoff = Column(Boolean, nullable=False, default=False)
    paused            = Column(Boolean, nullable=False, default=False)
    # Full per-match criteria applied to EVERY match in the competition (same
    # shape as a per-match alarm config). Null → legacy drama+kickoff behavior.
    config            = Column(_JSONB,  nullable=True)
    created_at        = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class WatchScoreCacheDB(_Base):
    """
    Persisted *final* watch scores so they survive restarts and deploys.

    A finished game's score is immutable, so a row here is permanent — written
    once when first computed, read forever after. This is what makes the feed
    badges instant: without it the in-memory cache is wiped on every Railway
    redeploy / cold-start and the app re-pays the BSD recompute. Live scores are
    NOT persisted (they change) — they stay in the in-memory cache (45 s TTL).
    """
    __tablename__ = "watch_score_cache"

    id            = Column(String, primary_key=True)   # "{league}_{date}_{home}_{away}"
    league        = Column(String, index=True)
    date          = Column(String, index=True)
    home          = Column(String)
    away          = Column(String)
    score         = Column(Float)
    tension       = Column(Float)
    flow          = Column(Float)
    clutch        = Column(Float)
    overtime      = Column(Boolean, default=False)
    buzzer_beater = Column(Boolean, default=False)
    computed_at   = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class CalendarSubscriptionDB(_Base):
    """Opaque, revocable calendar token -> subscription scope. The public webcal
    URL carries only this random token, never the FCM user_token."""
    __tablename__ = "calendar_subscriptions"

    token      = Column(String, primary_key=True)            # secrets.token_urlsafe(24)
    user_token = Column(String, nullable=False, index=True)  # FCM push token (private)
    scope      = Column(String, nullable=False)              # favorites|custom|all|world_cup
    params     = Column(_JSONB, nullable=False, default=dict)
    revoked    = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class SoccerHistoricPrefDB(_Base):
    """Per-user "Football Historic Moments" config. Its own table (not extra
    columns on user_preferences) so create_all provisions it with no ALTER, and
    the per-category flags live in one JSONB blob — new moment types need no
    schema change."""
    __tablename__ = "soccer_historic_prefs"

    user_token  = Column(String, primary_key=True)
    enabled     = Column(Boolean, nullable=False, default=False)
    alert_type  = Column(String,  nullable=False, default="silent")
    categories  = Column(_JSONB,  nullable=False, default=dict)   # {category_key: bool}
    updated_at  = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


def _mint_calendar_token() -> str:
    """High-entropy opaque token for calendar subscription URLs (~192 bits)."""
    return secrets.token_urlsafe(24)
def _init_db() -> None:
    """Create tables if they don't already exist, and run lightweight migrations."""
    if engine is None:
        log.warning("DB: No DATABASE_URL set – skipping table creation.")
        return
    try:
        _Base.metadata.create_all(bind=engine)
        log.info("DB: tables ready.")
    except Exception as exc:
        log.error("DB: failed to create tables – %s", exc)
        return
    migrations = [
        "ALTER TABLE alarms ADD COLUMN target_name   VARCHAR",
        "ALTER TABLE alarms ADD COLUMN start_quarter INTEGER",
        "ALTER TABLE favorites RENAME COLUMN hot_start_pts TO early_pts",
        "ALTER TABLE favorites RENAME COLUMN hot_start_q   TO early_pts_q",
        "ALTER TABLE user_preferences ADD COLUMN hist_alert_type VARCHAR NOT NULL DEFAULT 'silent'",
        "ALTER TABLE favorites      ADD COLUMN alert_type VARCHAR DEFAULT 'silent'",
        "ALTER TABLE favorite_teams ADD COLUMN alert_type VARCHAR DEFAULT 'silent'",
        # Partial index so is_active=True scans are fast even with thousands of rows
        "CREATE INDEX idx_alarms_active ON alarms (is_active) WHERE is_active = TRUE",
        # Fields needed to restart monitoring threads after a server restart
        "ALTER TABLE alarms ADD COLUMN game_id    VARCHAR",
        "ALTER TABLE alarms ADD COLUMN game_name  VARCHAR",
        "ALTER TABLE alarms ADD COLUMN alert_type    VARCHAR DEFAULT 'alarm'",
        "ALTER TABLE alarms ADD COLUMN home_team_id  VARCHAR",
        "ALTER TABLE alarms ADD COLUMN away_team_id  VARCHAR",
        "ALTER TABLE alarms ADD COLUMN created_at TIMESTAMPTZ",
        "ALTER TABLE favorites ADD COLUMN broadcast_only BOOLEAN DEFAULT FALSE NOT NULL",
        "ALTER TABLE favorite_teams ADD COLUMN broadcast_only BOOLEAN DEFAULT FALSE NOT NULL",
        "ALTER TABLE user_preferences ADD COLUMN sound_channel VARCHAR NOT NULL DEFAULT 'classic_alarm'",
        "ALTER TABLE alarms ADD COLUMN notify_at_start BOOLEAN DEFAULT FALSE NOT NULL",
        "ALTER TABLE favorite_teams ADD COLUMN notify_at_start BOOLEAN DEFAULT FALSE NOT NULL",
        "ALTER TABLE user_preferences ADD COLUMN language VARCHAR NOT NULL DEFAULT 'en'",
        "ALTER TABLE alarms ADD COLUMN game_date VARCHAR",
        "ALTER TABLE favorites ADD COLUMN paused BOOLEAN DEFAULT FALSE NOT NULL",
        "ALTER TABLE favorite_teams ADD COLUMN paused BOOLEAN DEFAULT FALSE NOT NULL",
        # League scoping (NBA, Euroleague, EuroCup, BCL, Winner League)
        "ALTER TABLE favorite_teams ADD COLUMN league VARCHAR DEFAULT 'nba'",
        "ALTER TABLE favorites      ADD COLUMN league VARCHAR DEFAULT 'nba'",
        "ALTER TABLE user_preferences ADD COLUMN radar_leagues VARCHAR NOT NULL DEFAULT 'nba'",
        "ALTER TABLE alarms         ADD COLUMN league VARCHAR DEFAULT 'nba'",
        "ALTER TABLE favorites      ADD COLUMN skip_euroleague_evening BOOLEAN DEFAULT FALSE NOT NULL",
        "ALTER TABLE favorite_teams ADD COLUMN skip_euroleague_evening BOOLEAN DEFAULT FALSE NOT NULL",
        "ALTER TABLE soccer_favorite_teams ADD COLUMN alt_team_ids VARCHAR",
        "ALTER TABLE soccer_favorite_teams ADD COLUMN competitions VARCHAR",
        # Soccer favorite PLAYERS gained alt ids (national team + provider ids).
        # Without this the upsert handler set row.alt_team_ids on an unmapped
        # attribute, so a player's national-team / alternate ids were silently
        # dropped and never matched in the feed.
        "ALTER TABLE soccer_favorites ADD COLUMN alt_team_ids VARCHAR",
        "ALTER TABLE favorite_teams ADD COLUMN alt_team_ids VARCHAR",
        "ALTER TABLE soccer_alarms ADD COLUMN match_name VARCHAR",
        # FavoritePlayerDB columns added to the model after the original
        # `favorites` table was created. Without these, GET /settings does a
        # `SELECT favorites.team_id ...` that 500s on UndefinedColumn — the
        # handler swallows it and returns empty defaults, so NO favorites
        # (teams or players) ever come back even though the saves succeeded.
        "ALTER TABLE favorites ADD COLUMN alt_team_ids VARCHAR",
        "ALTER TABLE favorites ADD COLUMN team_id   VARCHAR",
        "ALTER TABLE favorites ADD COLUMN team_name VARCHAR",
        "ALTER TABLE favorites ADD COLUMN td_watch  BOOLEAN DEFAULT FALSE NOT NULL",
        # Followed-competition alert criteria (league-wide soccer alarms).
        "ALTER TABLE soccer_favorite_competitions ADD COLUMN alert_type VARCHAR DEFAULT 'silent'",
        "ALTER TABLE soccer_favorite_competitions ADD COLUMN notify_at_kickoff BOOLEAN DEFAULT FALSE NOT NULL",
        "ALTER TABLE soccer_favorite_competitions ADD COLUMN paused BOOLEAN DEFAULT FALSE NOT NULL",
        # Full per-match criteria for team/league follows (1:1 with match alerts).
        "ALTER TABLE soccer_favorite_teams ADD COLUMN config JSONB",
        "ALTER TABLE soccer_favorite_competitions ADD COLUMN config JSONB",
    ]
    for sql in migrations:
        try:
            with engine.connect() as conn:
                conn.execute(text(sql))
                conn.commit()
        except Exception as exc:
            log.debug("schema: migration skipped (usually: column already exists): %s", exc)

    # ── v3 (soccer) — load multi-statement SQL file ───────────────────────
    soccer_schema_path = Path(__file__).resolve().parent / "migrations" / "001_soccer_schema.sql"
    if soccer_schema_path.exists():
        soccer_sql = soccer_schema_path.read_text(encoding="utf-8")
        # Statements separated by `;\n` (semicolons inside JSONB defaults won't trip
        # this because we keep them quoted on one line)
        for stmt in [s.strip() for s in soccer_sql.split(";\n") if s.strip()]:
            try:
                with engine.connect() as conn:
                    conn.execute(text(stmt))
                    conn.commit()
            except Exception as exc:
                log.warning("DB: soccer migration skipped (%s): %s", exc, stmt[:80])


def _migrate_team_ids_to_365() -> None:
    """
    Migrate any legacy team IDs (legacy or API-Basketball) in favorite_teams
    to 365scores IDs. Safe to re-run; rows already on 365 IDs are skipped.

    Player IDs are not auto-migrated — users re-add players from the in-app
    roster, which now serves 365scores IDs.
    """
    if engine is None:
        return
    from score365_adapter import LEGACY_TO_365_TEAM_ID

    try:
        with Session(engine) as session:
            teams = session.query(FavoriteTeamDB).all()
            migrated = 0
            for t in teams:
                new_id = LEGACY_TO_365_TEAM_ID.get(t.team_id)
                if new_id and new_id != t.team_id:
                    t.team_id = new_id
                    migrated += 1
            if migrated:
                session.commit()
                log.info("ID MIGRATION: %d favorite_team row(s) → 365scores IDs.", migrated)
    except Exception as exc:
        log.error("ID MIGRATION failed: %s", exc)
