---
name: missed-alarm
description: Investigate a report that a Clutch Alarm notification did not ring, rang late, or rang twice (basketball one-shot alarm, basketball favorite/radar/historical alert, or football alarm/follow). Use when the user says an alert didn't arrive, arrived late, duplicated, or "used to work". Finds the broken link with evidence before any code change.
---

# Missed-alarm investigation

An alarm that doesn't ring fails silently: no error, no crash, CI is green. So
don't guess and don't patch first. Walk the chain, find the first link with
no evidence, and only then fix it, test first.

## Past root causes

Check these first. Each one was real, and each looked like "it just didn't ring".

| Symptom | Root cause | Fix |
|---|---|---|
| One-shot alarm set mid-game never rang | With no other active alarm, `_alarm_poller` slept until the next game (up to 1 h); creating an alarm didn't wake it | #5: `_wake_alarm_poller()` from the alarm endpoints |
| Radar silent 07:00–10:00 Israel time | The dedup "day" rolled over mid-game, and late games vanished from the day's fetch | fcf5ae0: `monitor._alert_day()` = UTC−8 |
| Paused favorite still alerted | Radar loader ignored `paused` | 3bb3d5b |
| Football follows silent | `soccer_monitor._tick` returned early when `soccer_alarms` had no active row | #6 |
| "But it always worked before" | Other users' active alarms kept the poller on 60 s, and `points` conditions stay true, so a late check still rang. `score_diff ≤ N` can stop being true before a late check. | Explain why the bug was masked before |

## Step 0: Facts to collect from the reporter

Ask only for what is missing:
1. **Sport and feature:** one-shot alarm (score gap / player points / triple-double), favorite player, team or league, global radar, historical mode, football match alarm, football follow.
2. **Game and approximate time** (Israel time), and what happened in the game: the gap, the points, the quarter.
3. **Did anything arrive?** Check the Trophy Room (history) in the app.
4. **Ring or silent?** Favorites and radar default to `silent`.
5. **Phone state:** locked, app swiped away, battery optimization, Do Not Disturb.
6. **Last 8 characters of the push token.** Server logs show it as `[...xxxxxxxx]`. Never ask for or print the full token.

## Step 1: Map the report to its code path

| Feature | Stored in | Evaluated by | Cadence and gotchas |
|---|---|---|---|
| One-shot basketball alarm | `alarms` | `alarm_poller._alarm_poller` → `_check_and_fire` | 60 s while any alarm is active. Otherwise it sleeps until 2 min before the next game (1 min–1 h), or 6 h with no games. `game_id` is resolved by `_resolve_monitor_game_id` (`s365-` stripped, `bsd-` resolved by name). Deactivated after firing. |
| Basketball favorites, radar, historical | `favorites`, `favorite_teams`, `favorite_leagues`, `user_preferences` | radar thread in `monitor.py` | Dedup via `_fire_once`, keyed by alert day (`_alert_day`, UTC−8) + token + alert. The thread **stops** when no user has passive monitoring, and `_ensure_radar_running()` restarts it. |
| Football alarms and follows | `soccer_alarms`, `soccer_favorite_*`, `soccer_historic_prefs` | `soccer_monitor._radar_loop` | 25 s poll, plus a wake from the BSD WebSocket. |
| Delivery (all) | `notification_history` (on success) | `monitor._send_push_notification` | A data-only FCM message. `UnregisteredError` invalidates the token and deactivates its alarms. |
| Device | n/a | `mobile/firebaseMessaging.js` (killed/background), Notifee alarm channel | Guarded by the alarm-path hook. Don't edit without the user's approval. |

## Step 2: Database evidence (read-only)

Give the user [queries.sql](queries.sql) to run in Railway → Postgres → Data →
Query, after replacing `TOK8` with the token's last 8 characters. It shows:
- the user's settings and alert types
- their one-shot alarms
- their dedup keys
- their notification history around the game

## Step 3: Log evidence

Ask the user for the Railway logs around the game time, filtered by
`[...TOK8]` or the game name. Lines that matter:

- `ALARM REGISTERED | ...`: the alarm reached the server (time it was set).
- `Poller: next game at … sleeping N s`: the poller went into a long sleep. If this comes after `ALARM REGISTERED`, it is the #5 pattern.
- `ALARM EXPIRED | ... condition never met` / `game_date ... past`.
- `RADAR ALARM fire | ...`: the radar decided to fire.
- `RADAR DEBUG: MISS player_id=...`: a favorite player isn't in the boxscore. That is an id mismatch between providers.
- `RADAR: no active preferences for any user – stopping.` followed by no `RADAR: started.`: the radar thread was down.
- `DEDUP BLOCKED (memory|db) | <key> | ...TOK8`: the alert already fired today (alert day = UTC−8). All three paths (poller, radar, football) dedup through `_fire_once`.
- `FCM push sent → ...`: delivery accepted by FCM.
- `FCM: token unregistered – removing [...TOK8]`: the app was reinstalled, or the token rotated without migration.

## Step 4: Find the broken link

Go down the list and stop at the first "no":
1. **Is the setting stored and active?** The setting should have a row in the DB, with `is_active` / `paused` correct and the right `alert_type`. If not, it was never saved, it expired, or the token changed (check `/register-token` migration).
2. **Was the condition evaluated while true?** You need a fired-alert key or a fire log line. If there is none, the server never saw it true. Check:
   - poller sleep (log)
   - thread down
   - game-id resolution
   - league fetch failures (`Poller: ... games fetch failed`)
   - condition semantics, e.g. `score_diff` means gap **≤ threshold from `start_quarter` on**
3. **Was it sent?** Look for a `notification_history` row or `FCM push sent`. If the key exists but there is no history, the send failed (FCM error or unregistered token).
4. **Did the phone ring?** If history exists, the server did its job. Check:
   - `alert_type` = `silent`
   - the app's alarm channel and sound setting
   - battery optimization (the app shows a battery card)
   - Do Not Disturb
   - full-screen-intent permission
   - killed-state handling
5. **Rang twice:** two server processes (production must run a single uvicorn worker), or a dedup key that changed between checks (alert-day boundary).

State the conclusion as **evidence → link → cause**. Say plainly what is
confirmed and what is inferred. If there are no logs, say it is unconfirmed.

## Step 5: Fix

1. Write a failing test that reproduces the cause in `server/tests/`. Patterns:
   - `test_alarm_poller.py` monkeypatches `alarm_poller._poller_sleep` to stop after one cycle.
   - `test_soccer_tick_without_alarms.py` runs `_tick` against an empty table.
2. Fix it in a branch. Run `ruff check .` and `pytest` in `server/`.
3. Open a PR. The user merges; merging to `master` deploys production.
4. Ask the user to verify on a live game: set the same kind of alert, phone locked.

## Rules

- Queries are read-only. Never write to the production DB to "test".
- Never print a full push token. Use the last 8 characters.
- Never call `/admin/broadcast`.
- Device-side alarm files are guarded by `.claude/hooks/protect-alarm-path.mjs`. A change there needs the user's explicit approval and a real-phone test (locked, and app swiped away).
