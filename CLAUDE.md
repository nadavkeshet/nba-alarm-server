# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Language

Always respond in English, regardless of what language the user writes in.

## Project Overview

Clutch Alarm wakes sports fans up when a game is worth watching: basketball (NBA, EuroLeague, EuroCup, BCL, Winner League) and football. Users set one-shot alarms (score gap, player stats), follow teams, players and competitions, or turn on league-wide radars, and get loud push notifications that ring even in silent mode. It consists of an Expo/React Native Android app and a Python FastAPI backend. The iOS app lives in a separate repository but calls the same API.

See `ARCHITECTURE.md` for the full picture.

## Architecture

- **`mobile/`** — Expo/React Native app (TypeScript, version 2.0.0). Expo Router tabs in `app/(tabs)/` (Feed, Sports, Active; Favorites and Settings open from the drawer). React Context for theme and language, AsyncStorage for persistence, `services/api.ts` for every server call.
- **`server/`** — FastAPI backend (Python 3.12).
  - `main.py`: the app and its startup (`lifespan`), which starts the monitors and the poller.
  - `routers/`: all endpoints, one module per area, included by `main.py` in their original route order.
  - `alarm_poller.py`: the one-shot basketball alarm poller.
  - `db.py`: engine, ORM models, schema setup. Read `db.engine` at call time (tests swap it).
  - `store.py`: DB callbacks for `monitor.py`, token migration, startup cleanup.
  - `monitor.py`: basketball radar, `_fire_once` dedup, FCM sending. `soccer_monitor.py`: football radar.
  - `basketball_source.py` / `soccer_source.py`: data cascade, BSD first, 365scores fallback.
  - `watch_score.py` (basketball) and `drama_engine.py` (football): game ratings.
  - `i18n.py`: notification text (English, Hebrew).

**Notification flow:** monitors poll BSD / 365scores (plus the BSD WebSocket for live football) -> dedup check (`_fire_once`, memory + `fired_alerts` table) -> data-only FCM message -> the app builds the notification with Notifee on the alarm channel, which a native module patches to the alarm audio stream -> Expo plugins add full-screen intent and screen wake.

**Monitoring loops** (all in the one server process; run a single uvicorn worker or alerts double-fire):
1. Alarm poller — asyncio task in `alarm_poller.py` (started by `main.py`), one-shot basketball alarms, every 60 s.
2. Basketball radar — thread in `monitor.py`, favorites, global radar, historical mode.
3. Football radar — thread in `soccer_monitor.py`, football alarms and favorites.

**Database (PostgreSQL):** 14 tables, see `db.py` and `ARCHITECTURE.md`. Schema changes are additive, in `db._init_db`.

## Common Commands

### Mobile (from `mobile/`)
```bash
npm ci                 # Install dependencies
npm start              # Start Expo dev server
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint (expo lint)
npx expo export --platform android   # Bundle check, as in CI
```

### Server (from `server/`)
```bash
pip install -r requirements-dev.txt                                 # Install deps + ruff/pytest
python -m uvicorn main:app --reload --host 0.0.0.0 --port 8001     # Local dev
ruff check .                                                        # Lint
pytest                                                              # Tests
```

Production uses `Procfile`: `uvicorn main:app --host 0.0.0.0 --port $PORT`

## Claude Code guardrails

- **Alarm-path guard** (`.claude/hooks/protect-alarm-path.mjs`, wired in `.claude/settings.json`): a PreToolUse hook that asks the user before any edit, write or shell command changes `mobile/firebaseMessaging.js`, `mobile/alarmSoundHandler.ts`, `mobile/hooks/use-alarm-startup.ts`, `mobile/plugins/` or `mobile/android/`. A bug there silently stops alarms on locked or killed phones, and plugin changes need a store build. If the guard asks, explain why the change is needed; after it, test on a real phone (locked, and app swiped away).
- Tests: `node --test .claude/hooks/protect-alarm-path.test.mjs` (also in CI, `claude-hooks.yml`).
- **Skills** (`.claude/skills/`):
  - `missed-alarm`: runbook for "the alarm didn't ring": past root causes, code path per feature, read-only SQL, log lines, the broken-link checklist.
  - `ota-release`: Android OTA with a native-compatibility pre-flight (`scripts/ota-check.mjs`), staging first, `-p android` always, rollback command ready.

## Key Implementation Details

- **`mobile/config.ts`** sets `SERVER_URL` (local, dev or production).
- **Expo config plugins** (`mobile/plugins/`) inject the native alarm-audio module and set full-screen intent, screen wake, sound files and SDK versions.
- **`mobile/firebaseMessaging.js`** handles FCM in background/killed states; `alarmSoundHandler.ts` controls native alarm audio; `hooks/use-alarm-startup.ts` sets up the channel and token at launch.
- **i18n:** English + Hebrew. Mobile uses `i18n/en.ts` and `i18n/he.ts` via LanguageContext. Server uses `i18n.py`.
- **FCM token migration:** `/register-token` accepts the old token and moves all its data to the new one.
- **Shipped apps:** Android 2.0.0 and iOS builds call the API. Don't remove or change an endpoint, response shape or column they may use.
- **Deploys:** Railway deploys the server from the `master` branch of https://github.com/nadavkeshet/nba-alarm-server, so pushing to `master` ships to production. Mobile builds via EAS.
- **CI:** `.github/workflows/server-ci.yml` (ruff, pytest, Postgres schema test) and `mobile-ci.yml` (typecheck, lint, export).
