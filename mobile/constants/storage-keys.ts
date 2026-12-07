// AsyncStorage keys that more than one module reads or writes. Keys used by a
// single module stay next to that module.
//
// These strings are what users already have on their devices: renaming a
// value orphans the stored data (the FCM token, the chosen alarm sound, ...).
//
// firebaseMessaging.js, the background FCM handler that raises the alarm,
// still spells out 'nba_alarm_sound' and 'nba_confetti_pending' itself, so
// that critical path stays untouched.

/** This device's FCM push token, sent with every alarm and settings call. */
export const FCM_TOKEN_KEY = 'nba_fcm_token';

/** The alarm sound the user picked; read when registering the token. */
export const ALARM_SOUND_KEY = 'nba_alarm_sound';

/** Set by the background handler when a hit should show confetti on next open. */
export const CONFETTI_PENDING_KEY = 'nba_confetti_pending';

/** Cached Sports-tab payload, also read by Feed and Favorites. */
export const SPORTS_CACHE_KEY = 'sports_cache_v2';

/** Cached /all-teams-and-players basketball teams. */
export const ALL_TEAMS_CACHE_KEY = 'all_teams_cache_v1';

/** 'dark' | 'light'. Read by ThemeContext and by the crash screen. */
export const THEME_KEY = 'nba_alarm_theme';

/** 'en' | 'he'. Read by LanguageContext and by the crash screen. */
export const LANG_KEY = 'nba_alarm_lang';
