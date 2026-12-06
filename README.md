# 🏀⚽ Clutch Alarm

> **An alarm clock for sports fans.** Go to sleep, and the app wakes you up only when a game is worth watching.

<p align="center">
  <a href="https://clutchalarm.com">
    <img src="mobile/assets/images/icon.png" width="140" alt="Clutch Alarm"/>
  </a>
</p>

<p align="center">
  <a href="https://clutchalarm.com">🌐 Website</a> •
  <a href="https://clutchalarm.com/privacy">🔒 Privacy Policy</a> •
  <a href="mailto:feedback@clutchalarm.com">📬 Contact</a>
</p>

---

## 💡 The idea

Late NBA games and evening football shouldn't mean staying up all night just in case. **Clutch Alarm** watches every live game for you and wakes you **only** when something is happening: a close finish, a player going off, a comeback, an upset, or a historic stat line.

If nothing happens, you sleep through. 😴

## ✨ Features

**Basketball** (NBA, EuroLeague, EuroCup, Basketball Champions League, Israeli Winner League)

| Feature | What it does |
|---|---|
| 🔔 **Game alarm** | Fires when the score gap drops to your threshold, from the quarter you choose (or "last 5 minutes"). |
| 👤 **Player alarm** | Points goal, early scorer, or triple-double watch. Each condition fires on its own. |
| ⭐ **Favorites** | Follow teams and players with your own thresholds. Every game they play is watched for you. |
| 📡 **Global radar** | Scans every live game in the leagues you pick and alerts on any close finish. No setup per game. |
| 🏆 **Historical mode** | Rare stat lines: 40 points by halftime, 12+ threes, a quad-double threat. |

**Football**

| Feature | What it does |
|---|---|
| 🎭 **Drama radar** | A 0-10 drama score for every live match (score and time left, momentum, late cards, penalties and chances, what's at stake). Alerts when it crosses your threshold. |
| ⏱️ **Match moments** | Kickoff, goals, half-time, red cards, penalties, full-time, for the matches you follow. |
| ⭐ **Favorites** | Follow clubs, national teams, players and whole competitions, each with its own criteria. |
| 🚨 **Late drama & upsets** | Late equalizers, comebacks, an underdog leading. |

**Both sports**

| Feature | What it does |
|---|---|
| 📊 **Watch Score** | A 1-10 "was it worth watching?" rating for finished games. With No Spoiler mode on, the app hides final scores. |
| 🔊 **Real alarms** | Alarm sounds that ring on silent and vibrate mode, with a full-screen alert that wakes the screen.* |
| 🌍 **Bilingual** | English and Hebrew, with a right-to-left layout. |

> \* Ringing on silent, full-screen alerts and screen wake are Android features.

## 🏗️ How it works

```mermaid
flowchart LR
    subgraph Apps
        A[Android app<br/>Expo / React Native]
        I[iOS app<br/>SwiftUI, separate repo]
    end
    subgraph Server["FastAPI server (Railway)"]
        API[REST API]
        P[Alarm poller]
        R[Basketball radar]
        S[Football radar]
    end
    DB[(PostgreSQL)]
    D[Sports data<br/>BSD + 365scores]
    F[Firebase Cloud Messaging]

    A & I -->|settings, alarms, token| API
    API <--> DB
    P & R & S --> D
    P & R & S -->|dedup, then push| F
    F -->|data-only message| A & I
```

1. The apps send settings, alarms and their push token to the server.
2. Background workers watch live games: one poller for one-shot alarms, one radar loop per sport for favorites and league-wide alerts.
3. When a condition is met, the alert goes through a dedup check (memory + database), so it fires once per user per game, even across restarts.
4. The server sends a **data-only** FCM message. On Android the app shows it on an alarm-stream notification channel, so it rings even in silent mode.

More detail: [ARCHITECTURE.md](ARCHITECTURE.md).

## 📁 Repository layout

| Path | What's there | Stack |
|---|---|---|
| [`server/`](server/) | API, background monitors, data-source adapters, tests | Python 3.12, FastAPI, SQLAlchemy, PostgreSQL |
| [`mobile/`](mobile/) | Android app (version 2.0.0) | Expo 54, React Native, TypeScript |
| [`website/`](website/) | clutchalarm.com | Static HTML on Cloudflare Pages |
| [`docs/`](docs/) | App guide, football features, Hebrew localization notes | Markdown |
| iOS app | [Separate repository](https://github.com/ItamarKenan/NBA-Smart-Alarm) | SwiftUI |

## 🚀 Running it locally

### Server

```bash
cd server
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env    # then fill in what you need
python -m uvicorn main:app --reload --env-file .env --host 0.0.0.0 --port 8001
```

Configuration comes from environment variables, listed with explanations in [`server/.env.example`](server/.env.example). The main ones:

- `DATABASE_URL`: without it the server runs without a database. Live data works, and endpoints that save user data answer 503.
- `FIREBASE_SERVICE_ACCOUNT_JSON`: needed to send pushes. Without it, pushes are skipped and logged.
- `BZZOIRO_API_TOKEN`: the BSD data source. Without it, data comes from 365scores only.

### Android app

```bash
cd mobile
npm ci
npm start
```

The server address is set in [`mobile/config.ts`](mobile/config.ts) (`SERVER_URL`).

## ✅ Tests and CI

| | Command | Runs in CI |
|---|---|---|
| Server lint | `ruff check .` | ✔ |
| Server tests | `pytest` (370+ tests: alarm conditions, dedup, radar timing, calendar, Watch Score and more) | ✔, plus a schema test against a real PostgreSQL 16 |
| App type check | `npm run typecheck` | ✔ |
| App lint | `npm run lint` | ✔ |
| App build | `npx expo export --platform android` | ✔ |

Workflows: [`.github/workflows/`](.github/workflows/).

## 🔧 Services

| Service | Used for |
|---|---|
| **Railway** | Server hosting and PostgreSQL |
| **Firebase** | Push notifications (FCM) |
| **EAS** | Android builds |
| **Cloudflare Pages** | The website |

## 👥 Team

| | Role |
|---|---|
| **Nadav Keshet** | Creator, Android app, server |
| **Itamar Kenan** | iOS app |

## 📄 Legal

Not affiliated with, endorsed by, or connected to the NBA, EuroLeague, FIBA, FIFA, or any league, club or team. All names and marks belong to their owners.

---

<p align="center">
  <b>Clutch Alarm</b> © 2026 — <a href="https://clutchalarm.com">clutchalarm.com</a>
</p>
