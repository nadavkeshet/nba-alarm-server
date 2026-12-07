# Clutch Alarm: architecture

How the pieces fit together, and why some of them look the way they do. For a product overview and setup steps, see the [README](README.md).

## The big picture

```mermaid
flowchart TD
    subgraph Apps
        AND["Android app (mobile/)<br/>Expo Router, Notifee, native alarm module"]
        IOS["iOS app (separate repo)"]
    end

    subgraph Server["FastAPI server (server/), one process on Railway"]
        API["HTTP API<br/>main.py + routers/"]
        POLL["Alarm poller<br/>asyncio task, every 60 s"]
        BBR["Basketball radar<br/>thread, every 10 s"]
        FBR["Football radar<br/>thread, every 25 s"]
        WS["BSD live WebSocket<br/>live football events"]
        DEDUP["_fire_once dedup<br/>memory + fired_alerts table"]
    end

    DB[("PostgreSQL<br/>db.py")]
    SRC["Sports data<br/>BSD first, 365scores fallback"]
    FCM["Firebase Cloud Messaging"]

    AND & IOS -->|"settings, alarms, favorites, push token"| API
    API <--> DB
    POLL & BBR & FBR --> SRC
    WS --> FBR
    POLL & BBR & FBR --> DEDUP --> FCM
    DEDUP <--> DB
    FCM -->|"data-only message"| AND
    FCM -->|"APNs alert"| IOS
```

## Server

### One process, on purpose

The server runs as a **single uvicorn worker**. The background monitors and the BSD WebSocket live inside the web process (started from `lifespan` in `main.py`). A second worker would start a second copy of every monitor and send every alert twice.

Startup, in order:

1. `db._init_db()` creates missing tables and runs small additive migrations.
2. Today's fired-alert keys are loaded from the database (`store._load_fired_alerts_from_db`), so a restart never re-sends an alert.
3. Old and stale alarms are cleaned up.
4. Cache warmers start: rosters, today's games, the football search index, the feed.
5. The basketball radar, the football radar and the BSD WebSocket client start.
6. The alarm poller task starts.

### Module map

| Module | Responsibility |
|---|---|
| `main.py` | The app and its startup (`lifespan`): schema, caches, the monitors and the alarm poller |
| `routers/` | All endpoints, one module per area: basketball alarms, settings, feed and games, basketball and football data, football alarms and favorites, calendar, Watch Score, search, Active screen, pause/resume, test pushes, admin, health. `main.py` includes them in the order the routes were first registered, so the route table never changes |
| `alarm_poller.py` | One-shot basketball alarms: the async poller that checks each active alarm and fires it |
| `db.py` | Engine, all ORM models, schema setup. Callers read `db.engine` at call time, so tests can swap in a throwaway database |
| `store.py` | Database helpers that run outside requests: the callbacks `monitor.py` uses (including every user's radar settings), token migration, startup cleanup |
| `basketball_leagues.py` | Which league a team or alarm belongs to, league list parsing, game-id translation |
| `monitor.py` | Basketball radar (favorites, global radar, historical mode), `_fire_once` dedup, FCM sending |
| `soccer_monitor.py` | Football radar: drama, match moments, favorites, competitions, historic moments |
| `basketball_source.py`, `soccer_source.py` | One data cascade per sport: BSD where it covers the league, 365scores as fallback. Ids are source-tagged (`bsd-123`, `s365-456`) so the rest of the code doesn't care where data came from |
| `bzzoiro_adapter.py`, `bsd_basketball.py`, `bsd_websocket.py` | BSD (Bzzoiro Sports Data) clients: REST and the live WebSocket |
| `score365_adapter.py`, `score365_soccer_adapter.py`, `score365/` | 365scores clients |
| `watch_score.py` | Basketball Watch Score (1-10) from play-by-play, with a per-quarter fallback for leagues without play-by-play |
| `drama_engine.py` | Football drama score (0-10): game state, momentum, late events, stakes |
| `calendar_scope.py`, `calendar_ics.py` | Calendar subscriptions (webcal / ICS) |
| `i18n.py`, `team_names_he.py` | Notification text in English and Hebrew, Hebrew team names |

`monitor.py` never imports `main.py`. `main.py` hands it the database helpers at startup (`register_db_*`), which keeps the import graph one-way.

### Watching games

| Loop | What it watches | How often |
|---|---|---|
| Alarm poller (`main._alarm_poller`) | One-shot basketball alarms (score gap, player stats) | Every 60 s while alarms are active. With none active, it sleeps until the next tip-off (up to 6 h when no games are scheduled) |
| Basketball radar (`monitor`) | Every user's favorite teams and players, the global radar, historical mode | Every 10 s |
| Football radar (`soccer_monitor`) | Football alarms, followed clubs, players and competitions | Every 25 s, plus live events from the BSD WebSocket |

### Firing an alert exactly once

Every alert goes through `monitor._fire_once(key, token)`:

- The key includes the user's token and the **alert day**, so different users never block each other.
- The alert day doesn't roll over mid-game (`_ALERT_DAY_ROLLOVER`). A late game that crosses midnight keeps the same day.
- Keys live in an in-memory set and in the `fired_alerts` table. Startup loads today's keys back and deletes older ones.

### Push messages

`monitor._send_push_notification` sends a **data-only** FCM message (`title`, `body`, `channel_id`, `alert_type`, `sound`) with high priority:

- **Android:** the app wakes up and builds the notification itself with Notifee on the alarm channel. That is what lets it ring in silent mode and show a full-screen alert.
- **iOS:** the same message carries an APNs alert with the sound file.

A token that Firebase reports as unregistered deactivates that token's alarms, but keeps its favorites and settings. When the app registers a new token and sends the old one (`/register-token`), every row moves to the new token (`store._migrate_token`).

### Shipped apps come first

Android 2.0.0 and the iOS builds already in users' hands call this API, and they can't be updated all at once. So:

- Endpoints and response shapes are not removed while any shipped build may call them. The `/epg` endpoints, for example, return empty but valid answers for builds that still ask for a TV guide.
- Refactors are checked by comparing the full route table and OpenAPI schema with production's.
- Database changes are additive, with defaults (`_init_db`).

### Database

| Table | Holds |
|---|---|
| `alarms` | One-shot basketball alarms (game or player) |
| `favorites`, `favorite_teams`, `favorite_leagues` | Basketball favorites with each one's alert settings |
| `user_preferences` | Global radar, historical mode, language, sound channel |
| `soccer_alarms` | One-shot football alarms |
| `soccer_favorites`, `soccer_favorite_teams`, `soccer_favorite_competitions` | Football favorites and their criteria |
| `soccer_historic_prefs` | Football historic-moment preferences |
| `fired_alerts` | Dedup keys for the current alert day |
| `notification_history` | Sent notifications (the in-app history) |
| `watch_score_cache` | Computed Watch Scores |
| `calendar_subscriptions` | Calendar feed tokens and scopes |

## Android app

| Path | Role |
|---|---|
| `app/(tabs)/` | Expo Router tabs: Feed, Sports, Active. Favorites and Settings open from the side drawer |
| `app/(tabs)/index.tsx` | Hidden start route: runs `useAlarmStartup` and redirects to Feed |
| `hooks/use-alarm-startup.ts` | Creates the alarm channel, gets the FCM token and registers it, shows alerts that arrive while the app is open |
| `firebaseMessaging.js` | Handles pushes while the app is in the background or closed |
| `alarmSoundHandler.ts` | Starts and stops the alarm sound through the native module |
| `plugins/` | Expo config plugins: the native `AlarmChannel` module (alarm audio stream), full-screen intent, screen wake, sound files, SDK versions |
| `services/api.ts` | The one place that talks to the server |
| `components/`, `context/`, `i18n/` | UI pieces, theme and language state, English and Hebrew strings |

## Testing and CI

- **Server:** `ruff` and `pytest` on every push, including a schema test against a real PostgreSQL 16. The tests cover alarm conditions, dedup, radar timing around midnight, pause, calendar scope, Watch Score and more. Tests that call live providers are skipped unless their keys are set.
- **App:** TypeScript type check, ESLint, and a full Android bundle (`expo export`) on every push that touches `mobile/`.
