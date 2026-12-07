-- Missed-alarm evidence for ONE user. Read-only.
-- Replace every TOK8 with the last 8 characters of the push token
-- (logs show it as [...xxxxxxxx]). Full tokens are never selected.
-- Run each block separately in Railway -> Postgres -> Data -> Query.

-- 1. Settings: radar / historical switches and their alert types
SELECT right(user_token, 8) AS tok8, radar_enabled, radar_gap, radar_start_q, radar_leagues,
       alert_type AS radar_alert_type, historical_mode_enabled, hist_alert_type,
       sound_channel, language, created_at
FROM user_preferences WHERE right(user_token, 8) = 'TOK8';

-- 2. One-shot basketball alarms (inactive rows are purged after 7 days)
SELECT id, condition_type, threshold, start_quarter, target_name, game_id, game_name, league,
       game_date, alert_type, is_active, created_at
FROM alarms WHERE right(user_token, 8) = 'TOK8'
ORDER BY created_at DESC LIMIT 20;

-- 3. Basketball favorites (paused / silent are the usual suspects)
SELECT 'player' AS kind, target_name AS name, league, alert_type, paused,
       concat('pts>=', total_pts, ' early=', early_pts, '@Q', early_pts_q, ' td=', td_watch) AS rule
FROM favorites WHERE right(user_token, 8) = 'TOK8'
UNION ALL
SELECT 'team', team_name, league, alert_type, paused, concat('gap<=', score_gap, ' from Q', start_quarter)
FROM favorite_teams WHERE right(user_token, 8) = 'TOK8'
UNION ALL
SELECT 'league', league, league, alert_type, paused, concat('gap<=', score_gap, ' from Q', start_quarter)
FROM favorite_leagues WHERE right(user_token, 8) = 'TOK8';

-- 4. Football alarms and follows
SELECT 'alarm' AS kind, alarm_type AS what, match_name AS name, alert_type, NOT is_active AS off, created_at
FROM soccer_alarms WHERE right(user_token, 8) = 'TOK8'
UNION ALL
SELECT 'team', team_id, team_name, alert_type, paused, created_at
FROM soccer_favorite_teams WHERE right(user_token, 8) = 'TOK8'
UNION ALL
SELECT 'competition', competition_id, competition_id, alert_type, paused, created_at
FROM soccer_favorite_competitions WHERE right(user_token, 8) = 'TOK8'
UNION ALL
SELECT 'player', player_id, player_name, alert_type, paused, created_at
FROM soccer_favorites WHERE right(user_token, 8) = 'TOK8'
ORDER BY created_at DESC;

-- 5. Dedup keys: what the server decided to fire (key = DAY_TOKEN_ALERTKEY)
SELECT fired_at, split_part(key, '_', 1) AS alert_day,
       substring(key FROM position('TOK8' IN key) + 8) AS alert_key
FROM fired_alerts WHERE key LIKE '%TOK8%'
ORDER BY fired_at DESC LIMIT 30;

-- 6. What was actually sent (written only after FCM accepted it)
SELECT sent_at, title, body
FROM notification_history WHERE right(user_token, 8) = 'TOK8'
ORDER BY sent_at DESC LIMIT 30;
