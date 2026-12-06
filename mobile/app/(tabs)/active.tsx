import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { FCM_TOKEN_KEY } from '../../constants/storage-keys';
import messaging from '@react-native-firebase/messaging';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme, type AppColors } from '../../context/ThemeContext';
import { useLanguage, type TFunc } from '../../context/LanguageContext';
import { friendlyError } from '../../utils/errors';
import { ConfirmDialog, type ConfirmRequest } from '../../components/confirm-dialog';
import { useReduceMotion } from '../../hooks/use-reduce-motion';
import { BatteryWarningCard } from '../../components/battery-card';
import {
  Animated,
  InteractionManager,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { SkeletonAlarmCard } from '../../components/skeleton-card';
import { TeamBadge } from '../../components/TeamBadge';
import { TabHeader } from '../../components/tab-header';
import { RefreshBar } from '../../components/refresh-bar';

import { apiDelete, apiGet, apiPostJson } from '../../services/api';
import { translateGameName, teamFullToHe } from '../../utils/teamNames';
import { listAlarms, deleteAlarm as deleteSoccerAlarm, getFavorites as getSoccerFavorites, deleteFavTeam as deleteSoccerFavTeam } from '../../services/soccer-service';
import { unfollowTeam } from '../../services/follow-service';
import type { SoccerAlarm, SoccerAlarmType, SoccerFavTeam, SoccerFavPlayer } from '../../types/soccer';
import { gapLabel } from '../../utils/quarters';

const TROPHY_KEY        = 'nba_alarm_recent_hits';
const ACTIVE_CACHE_KEY  = 'active_v1';
const SOCCER_CACHE_KEY  = 'soccer_alarms_v1';

// ─── Types ────────────────────────────────────────────────────────────────────

interface GameAlarm {
  game_id: string;
  game_name: string;
  max_diff: number;
  start_quarter: number;
  alert_type: string;
  status: string;
  started_at: string;
  notify_at_start?: boolean;
  threshold?: number;
}

interface PlayerAlarm {
  game_id: string;
  game_name: string;
  player_id: string;
  player_name: string;
  condition: string;
  pts_threshold: number;
  alert_type: string;
  status: string;
  started_at: string;
}

interface GlobalRadar {
  enabled: boolean;
  running: boolean;
  max_diff: number;
  start_quarter: number;
  leagues?: string[];
}

interface FavTeam {
  team_id:         string;
  team_name:       string;
  max_diff:        number;
  start_quarter:   number;
  notify_at_start?: boolean;
  paused?:         boolean;
}

interface FavPlayer {
  name:          string;
  total_pts:     number;
  early_pts_q:   number;
  early_pts:     number;
  td_watch:      boolean;
  alert_type:    string;
  paused?:       boolean;
}

interface DbAlarm {
  alarm_id:         number;
  target_id:        string;
  target_name:      string;
  condition_type:   string;
  threshold:        number;
  start_quarter?:   number;
  home_team_id?:    string;
  away_team_id?:    string;
  home_logo?:       string;
  away_logo?:       string;
  notify_at_start?: boolean;
  game_date?:       string;  // "YYYYMMDD" — present for future-day alarms
}

interface HistoricalCats {
  scoring_40_half: boolean;
  threes_11: boolean;
  quad_double_threat: boolean;
}

interface ActiveMonitors {
  game_alarms:      GameAlarm[];
  player_alarms:    PlayerAlarm[];
  db_alarms:        DbAlarm[];
  global_radar:     GlobalRadar;
  favorite_teams:   FavTeam[];
  favorite_players: Record<string, FavPlayer>;
  historical_mode:  { enabled: boolean; categories: HistoricalCats };
}

interface TrophyHit {
  title: string;
  body: string;
  receivedAt: string;
}

// ─── Theme ────────────────────────────────────────────────────────────────────


const CONDITION_LABEL: Record<string, string> = {
  pts_goal:      'active.condPtsGoal',
  pts_early:     'active.condEarly',
  triple_double: 'active.condTriple',
};

const SOCCER_ALARM_TYPE_KEY: Record<string, string> = {
  drama_radar:   'soccer.alarm.dramaRadar',
  late_drama:    'soccer.alarm.lateDrama',
  score_gap:     'soccer.alarm.scoreGap',
  match_moments: 'soccer.alarm.matchMoments',
  card_penalty:  'soccer.alarm.cardPenalty',
  big_chance:    'soccer.alarm.bigChance',
  comeback:      'soccer.alarm.comeback',
  sensation:     'soccer.alarm.sensation',
  match:         'soccer.alarm.kickoff',
  knockout_et:   'soccer.alarm.knockoutEt',
  red_card:      'soccer.alarm.redOrPenalty',
  hat_trick:     'soccer.alarm.hatTrickWatch',
  penalty:       'soccer.alarm.redOrPenalty',
  player_alert:  'soccer.alarm.tab.player',
};

function soccerAlarmLabel(type: SoccerAlarmType, t: (k: string) => string): string {
  return t(SOCCER_ALARM_TYPE_KEY[type] ?? 'soccer.alarm.title');
}

function soccerAlarmDetails(alarm: SoccerAlarm, t: TFunc): string[] {
  const cfg = alarm.config ?? {};
  const details: string[] = [];

  switch (alarm.alarm_type) {
    case 'drama_radar':
      if (alarm.threshold != null) details.push(t('ux.active.dramaMin', alarm.threshold.toFixed(1)));
      break;
    case 'score_gap':
      if (alarm.threshold != null) details.push(t(alarm.threshold === 1 ? 'ux.active.maxGoal' : 'ux.active.maxGoals', alarm.threshold));
      if (cfg.from_minute != null) details.push(`${t('soccer.alarm.gapFrom').toLowerCase()} ${cfg.from_minute}'`);
      break;
    case 'late_drama': {
      const diff = cfg.max_diff;
      const mins = cfg.last_minutes;
      if (diff === 0 || diff === '0') details.push(t('soccer.alarm.tiedOnly'));
      else if (diff != null) details.push(t(Number(diff) === 1 ? 'ux.active.maxGoal' : 'ux.active.maxGoals', String(diff)));
      if (mins != null) details.push(`${t('soccer.alarm.ldLastMin').toLowerCase()} ${mins}'`);
      break;
    }
    case 'match_moments': {
      const on: string[] = [];
      if (cfg.kickoff)     on.push(t('soccer.alarm.mm.kickoff'));
      if (cfg.goals)       on.push(t('soccer.alarm.mm.goals'));
      if (cfg.halftime)    on.push(t('soccer.alarm.mm.halftime'));
      if (cfg.second_half) on.push(t('soccer.alarm.mm.secondHalf'));
      if (cfg.red_cards)   on.push(t('soccer.alarm.mm.redCards'));
      if (cfg.penalties)   on.push(t('soccer.alarm.mm.penalties'));
      if (cfg.match_end)   on.push(t('soccer.alarm.mm.matchEnd'));
      if (cfg.lineups)     on.push(t('soccer.alarm.mm.lineups'));
      if (on.length) details.push(on.join(' · '));
      break;
    }
    case 'card_penalty': {
      const parts: string[] = [];
      if (cfg.red_card)  parts.push(t('soccer.alarm.mm.redCards'));
      if (cfg.penalty)   parts.push(t('soccer.alarm.mm.penalties'));
      if (parts.length)  details.push(parts.join(' · '));
      break;
    }
    case 'big_chance':
      if (cfg.sensitivity) details.push(t('ux.active.sensitivity', t(`soccer.alarm.sens.${String(cfg.sensitivity)}`)));
      break;
    default:
      break;
  }
  return details;
}

// ─── Static styles for module-level components ────────────────────────────────
// These components are defined outside ActiveScreen so they cannot access the
// theme-computed `styles` object. Static/structural styles go here; dynamic
// colors are passed as props.

const pillStyles = StyleSheet.create({
  pill:    { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, marginBottom: 6 },
  pillDot: { width: 6, height: 6, borderRadius: 3, marginRight: 5 },
  pillText:{ fontSize: 10, fontWeight: '900' as const, letterSpacing: 1 },
  pillTextHe: { letterSpacing: 0 },
});

const cardLiveStyle = { flexDirection: 'row' as const, alignItems: 'center' as const, backgroundColor: 'rgba(255,107,0,0.04)', borderRadius: 12, borderWidth: 1.5, borderColor: 'rgba(255,107,0,0.25)', padding: 12 };
const pulsingBorderStyle = { ...StyleSheet.absoluteFillObject, borderRadius: 12, borderWidth: 1.5, borderColor: 'rgba(255,107,0,0.85)' };

// ─── Pulsing Card (for LIVE alarms) ───────────────────────────────────────────

const PulsingCard = React.memo(function PulsingCard({ children, cardStyle }: { children: React.ReactNode; cardStyle: object }) {
  const pulse = useRef(new Animated.Value(0)).current;
  const reduceMotion = useReduceMotion();

  useEffect(() => {
    // With reduced motion the bright border just stays on.
    if (reduceMotion) { pulse.setValue(1); return; }
    // Defer animation start until after the tab-switch interaction completes
    // so it doesn't compete with the navigation gesture on the JS thread
    let loop: Animated.CompositeAnimation | null = null;
    const handle = InteractionManager.runAfterInteractions(() => {
      loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulse, { toValue: 1, duration: 1400, useNativeDriver: true }),
          Animated.timing(pulse, { toValue: 0, duration: 1400, useNativeDriver: true }),
        ]),
      );
      loop.start();
    });
    // Stop the loop too: it used to keep running after the card was gone.
    return () => { handle.cancel(); loop?.stop(); };
  }, [pulse, reduceMotion]);

  return (
    // Base card keeps a faint static border; the bright border fades in/out
    // via an absolutely-positioned overlay — opacity is native-driver safe
    <View style={[cardStyle, cardLiveStyle]}>
      <Animated.View style={[pulsingBorderStyle, { opacity: pulse }]} pointerEvents="none" />
      {children}
    </View>
  );
});

// ─── Status Pills ─────────────────────────────────────────────────────────────

const LivePill = React.memo(function LivePill({ label, color, bg }: { label: string; color: string; bg: string }) {
  const { isHebrew } = useLanguage();
  return (
    <View style={[pillStyles.pill, { backgroundColor: bg }]}>
      <View style={[pillStyles.pillDot, { backgroundColor: color }]} />
      <Text style={[pillStyles.pillText, { color }, isHebrew && pillStyles.pillTextHe]}>{label}</Text>
    </View>
  );
});

/** Format "YYYYMMDD" → e.g. "Apr 4" */
function formatGameDate(s: string | undefined | null, t: TFunc): string | null {
  if (!s || s.length !== 8) return null;
  const year  = parseInt(s.slice(0, 4), 10);
  const month = parseInt(s.slice(4, 6), 10) - 1;
  const day   = parseInt(s.slice(6, 8), 10);
  const today = new Date();
  const d     = new Date(year, month, day);
  // If same calendar day as today, return null (no badge needed)
  if (d.getFullYear() === today.getFullYear() &&
      d.getMonth()    === today.getMonth()    &&
      d.getDate()     === today.getDate()) return null;
  return d.toLocaleDateString(t('ux.dateLocale'), { month: 'short', day: 'numeric' });
}

// ─── ActiveScreen ─────────────────────────────────────────────────────────────

export default function ActiveScreen() {
  const { colors: C } = useTheme();
  const { t, isHebrew } = useLanguage();
  const styles = useMemo(() => makeStyles(C, isHebrew), [C, isHebrew]);
  const [data, setData]           = useState<ActiveMonitors | null>(null);
  const [loading, setLoading]     = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError]         = useState<string | null>(null);
  const [trophies, setTrophies]   = useState<TrophyHit[]>([]);
  const [soccerAlarms, setSoccerAlarms] = useState<SoccerAlarm[]>([]);
  const [soccerFavs, setSoccerFavs]     = useState<{ teams: SoccerFavTeam[]; players: SoccerFavPlayer[] } | null>(null);
  const tokenRef                  = useRef<string | null>(null);
  // Tracks whether we've ever completed a load — used to skip showing the
  // skeleton on subsequent tab-focus refreshes (stale-while-revalidate)
  const dataLoadedRef             = useRef(false);

  // One dialog for every delete confirm, and for the notice when a delete or
  // a change didn't go through (it used to fail silently).
  const [dialog, setDialog] = useState<ConfirmRequest | null>(null);
  const showConfirm = useCallback(
    (message: string, onConfirm: () => void, title?: string, confirmLabel?: string) =>
      setDialog({ title: title ?? t('active.removeAlert'), message, onConfirm, confirmLabel }),
    [t],
  );
  const showFailure = useCallback(
    (e: unknown) => setDialog({ title: t('ux.err.notSaved'), message: friendlyError(e, t) }),
    [t],
  );

  const resolveToken = useCallback(async (): Promise<string | null> => {
    if (tokenRef.current) return tokenRef.current;
    // Fast path: token is already stored in AsyncStorage by _layout.tsx on registration
    try {
      const stored = await AsyncStorage.getItem(FCM_TOKEN_KEY);
      if (stored) { tokenRef.current = stored; return stored; }
    } catch {}
    // Slow path: ask Firebase (first launch before token is stored)
    try {
      const token = await messaging().getToken();
      tokenRef.current = token;
      return token;
    } catch (e) {
      console.warn('[Active] Could not resolve push token:', e);
      return null;
    }
  }, []);

  const togglePauseFav = useCallback(async (type: 'players' | 'teams', id: string, currentPaused: boolean) => {
    const token = await resolveToken();
    if (!token) return;
    const next = !currentPaused;
    const endpoint = type === 'players'
      ? `/settings/players/${id}/pause`
      : `/settings/teams/${id}/pause`;
    const applyPaused = (paused: boolean) => setData(prev => {
      if (!prev) return prev;
      if (type === 'players') {
        return {
          ...prev,
          favorite_players: {
            ...prev.favorite_players,
            [id]: { ...prev.favorite_players[id], paused },
          },
        };
      }
      return {
        ...prev,
        favorite_teams: prev.favorite_teams.map(t => t.team_id === id ? { ...t, paused } : t),
      };
    });
    // Flip it on screen at once, and flip it back if the server says no.
    applyPaused(next);
    try {
      const resp = await apiPostJson(endpoint, { user_token: token, paused: next });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    } catch (e) {
      applyPaused(currentPaused);
      showFailure(e);
    }
  }, [resolveToken, showFailure]);

  const removeSoccerFavTeam = useCallback((teamId: string, name: string) => {
    showConfirm(t('ux.confirm.removeFav', name), async () => {
      const token = await resolveToken();
      if (!token) return;
      try {
        await deleteSoccerFavTeam(teamId, token);
      } catch (e) {
        showFailure(e);
        return;
      }
      setSoccerFavs(prev => prev ? { ...prev, teams: prev.teams.filter(t => t.team_id !== teamId) } : prev);
      await unfollowTeam(teamId).catch(() => {});
    }, t('ux.confirm.removeFavTitle'), t('settings.remove'));
  }, [resolveToken, showConfirm, showFailure, t]);

  // Store received FCM alarm notifications in AsyncStorage for Trophy Room
  useEffect(() => {
    const unsub = messaging().onMessage(async remoteMessage => {
      const data = remoteMessage.data ?? {};
      if (!data.title && !data.body) return;
      const hit: TrophyHit = {
        title:      String(data.title ?? 'Alarm Fired'),
        body:       String(data.body  ?? ''),
        receivedAt: new Date().toISOString(),
      };
      try {
        const raw  = await AsyncStorage.getItem(TROPHY_KEY);
        const prev = raw ? (JSON.parse(raw) as TrophyHit[]) : [];
        const next = [hit, ...prev].slice(0, 10);
        await AsyncStorage.setItem(TROPHY_KEY, JSON.stringify(next));
        setTrophies(next);
      } catch {}
    });
    return () => unsub();
  }, []);

  const loadTrophies = async () => {
    try {
      const raw = await AsyncStorage.getItem(TROPHY_KEY);
      if (raw) setTrophies(JSON.parse(raw) as TrophyHit[]);
    } catch {}
  };

  const load = useCallback(async () => {
    setError(null);

    // Cold-start fast path: restore both caches from AsyncStorage before any network call
    if (!dataLoadedRef.current) {
      try {
        const [actRaw, socRaw] = await Promise.all([
          AsyncStorage.getItem(ACTIVE_CACHE_KEY),
          AsyncStorage.getItem(SOCCER_CACHE_KEY),
        ]);
        if (actRaw) { setData(JSON.parse(actRaw)); setLoading(false); dataLoadedRef.current = true; }
        if (socRaw) setSoccerAlarms(JSON.parse(socRaw));
      } catch {}
    }

    // Show skeleton only if nothing was restored from cache
    if (!dataLoadedRef.current) setLoading(true);

    try {
      const token = await resolveToken();
      if (!token) {
        if (!dataLoadedRef.current) setError(t('ux.err.noToken'));
        return;
      }
      const resp = await apiGet(`/active-monitors?user_token=${encodeURIComponent(token)}`);
      if (!resp.ok) throw new Error(`Server returned ${resp.status}`);
      const raw = await resp.json();
      const d: ActiveMonitors = {
        ...raw,
        db_alarms:        Array.isArray(raw.db_alarms)       ? raw.db_alarms       : [],
        game_alarms:      Array.isArray(raw.game_alarms)     ? raw.game_alarms     : [],
        player_alarms:    Array.isArray(raw.player_alarms)   ? raw.player_alarms   : [],
        favorite_teams:   Array.isArray(raw.favorite_teams)  ? raw.favorite_teams  : [],
        favorite_players: raw.favorite_players && typeof raw.favorite_players === 'object'
          ? raw.favorite_players : {},
      };
      setData(d);
      AsyncStorage.setItem(ACTIVE_CACHE_KEY, JSON.stringify(d)).catch(() => {});

      // Soccer alarms + favorites: non-blocking, persisted separately
      listAlarms(token)
        .then(alarms => {
          setSoccerAlarms(alarms);
          AsyncStorage.setItem(SOCCER_CACHE_KEY, JSON.stringify(alarms)).catch(() => {});
        })
        .catch(() => {});
      getSoccerFavorites(token)
        .then(favs => setSoccerFavs({ teams: favs.teams, players: favs.players }))
        .catch(() => {});
    } catch (e: any) {
      if (!dataLoadedRef.current) setError(friendlyError(e, t));
    } finally {
      dataLoadedRef.current = true;
      setLoading(false);
    }
  }, [resolveToken, t]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const cancelSoccerAlarm = useCallback(async (alarm: SoccerAlarm) => {
    const token = await resolveToken();
    if (!token) return;
    showConfirm(t('active.deleteConfirm'), async () => {
      try {
        await deleteSoccerAlarm(alarm.id, token);
        setSoccerAlarms(prev => prev.filter(a => a.id !== alarm.id));
      } catch (e) {
        showFailure(e);
      }
    });
  }, [resolveToken, showConfirm, showFailure, t]);

  useFocusEffect(
    useCallback(() => {
      load();
      loadTrophies();
    }, [load]),
  );

  // ── Derived state — memoised so filters don't re-run on every render ───

  const derived = useMemo(() => {
    const allDbAlarms    = Array.isArray(data?.db_alarms) ? data!.db_alarms : [];
    const dbGameAlarms   = allDbAlarms.filter(a => (a.condition_type ?? '').trim().toLowerCase() === 'score_diff');
    const dbPlayerAlarmsFlat = allDbAlarms.filter(a => {
      const ct = (a.condition_type ?? '').trim().toLowerCase();
      return ct === 'points' || ct === 'triple_double';
    });
    const liveGameAlarms   = Array.isArray(data?.game_alarms)   ? data!.game_alarms   : [];
    const livePlayerAlarmsFlat = Array.isArray(data?.player_alarms) ? data!.player_alarms : [];

    // Group player alarms by player so multiple conditions show as one card
    const livePlayerAlarmGroups: PlayerAlarm[][] = [];
    const livePlayerMap = new Map<string, PlayerAlarm[]>();
    for (const a of livePlayerAlarmsFlat) {
      const group = livePlayerMap.get(a.player_id) ?? [];
      group.push(a);
      livePlayerMap.set(a.player_id, group);
    }
    livePlayerMap.forEach(g => livePlayerAlarmGroups.push(g));

    const dbPlayerAlarmGroups: DbAlarm[][] = [];
    const dbPlayerMap = new Map<string, DbAlarm[]>();
    for (const a of dbPlayerAlarmsFlat) {
      const group = dbPlayerMap.get(a.target_id) ?? [];
      group.push(a);
      dbPlayerMap.set(a.target_id, group);
    }
    dbPlayerMap.forEach(g => dbPlayerAlarmGroups.push(g));

    const histCats = data?.historical_mode?.categories;
    const activeCategories = histCats ? [
      histCats.scoring_40_half    && 'settings.scoring40',
      histCats.threes_11          && 'settings.threes11',
      histCats.quad_double_threat && 'settings.quadDouble',
    ].filter(Boolean) as string[] : [];
    const soccerGameAlarms   = soccerAlarms.filter(a => a.alarm_type !== 'player_alert');
    const soccerPlayerAlarms = soccerAlarms.filter(a => a.alarm_type === 'player_alert');

    return { dbGameAlarms, liveGameAlarms, livePlayerAlarmGroups, dbPlayerAlarmGroups, activeCategories, soccerGameAlarms, soccerPlayerAlarms };
  }, [data, soccerAlarms]);

  const cancelGameAlarm = (alarm: GameAlarm) => {
    showConfirm(t('active.deleteConfirm'), () => {
      const token = tokenRef.current;
      const param = token ? `?user_token=${encodeURIComponent(token)}` : '';
      apiDelete(`/active-monitors/game/${alarm.game_id}${param}`)
        .then(resp => {
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          return load();
        })
        .catch(showFailure);
    });
  };

  const cancelPlayerAlarm = (alarms: PlayerAlarm[]) => {
    const first = alarms[0];
    showConfirm(t('active.deleteConfirm'), () => {
      const token = tokenRef.current;
      const param = token ? `?user_token=${encodeURIComponent(token)}` : '';
      // A single DELETE cancels all condition threads for this player on the server
      apiDelete(`/active-monitors/player/${first.player_id}${param}`)
        .then(resp => {
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          return load();
        })
        .catch(showFailure);
    });
  };

  const cancelDbAlarm = (alarm: DbAlarm) => {
    showConfirm(t('active.deleteConfirm'), async () => {
      const token = tokenRef.current;
      if (!token) return;
      const path = `/active-monitors/db/${alarm.alarm_id}?user_token=${encodeURIComponent(token)}`;
      try {
        const resp = await apiDelete(path);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        setData(prev => prev ? {
          ...prev,
          db_alarms: prev.db_alarms.filter(a => a.alarm_id !== alarm.alarm_id),
        } : prev);
      } catch (e) {
        showFailure(e);
      }
    });
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.container}>
        <TabHeader title={t('active.title')} />
        <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
          {[0, 1, 2].map(i => (
            <View key={i} style={styles.section}>
              <SkeletonAlarmCard />
              <SkeletonAlarmCard />
            </View>
          ))}
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (error) {
    return (
      <SafeAreaView style={styles.container}>
        <TabHeader title={t('active.title')} />
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
          <Ionicons name="cloud-offline-outline" size={48} color={C.border} />
          <Text style={[styles.emptyHint, { marginTop: 12 }]}>{error}</Text>
          <TouchableOpacity style={[styles.refreshBtn, { marginTop: 24 }]} onPress={() => load()}>
            <Text style={styles.refreshBtnText}>{t('active.tryAgain')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const radar    = data?.global_radar;
  const hist     = data?.historical_mode;

  const { dbGameAlarms, liveGameAlarms, livePlayerAlarmGroups, dbPlayerAlarmGroups, activeCategories, soccerGameAlarms, soccerPlayerAlarms } = derived;
  const totalGameAlarms   = liveGameAlarms.length + dbGameAlarms.length + soccerGameAlarms.length;
  const totalPlayerAlarms = livePlayerAlarmGroups.length + dbPlayerAlarmGroups.length + soccerPlayerAlarms.length;

  return (
    <SafeAreaView style={styles.container}>
      <TabHeader title={t('active.title')} />

      <RefreshBar visible={refreshing} />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 40 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={C.orange}
            colors={[C.orange]}
          />
        }
      >
        {/* Shown only while Android may hold the app back in the background. */}
        <BatteryWarningCard />

        {/* ── Game Alarms ─────────────────────────────────────────────────── */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{t('active.gameAlarms')}</Text>
            <View style={[styles.badge, { backgroundColor: totalGameAlarms ? C.red : C.border }]}>
              <Text style={styles.badgeText}>{totalGameAlarms}</Text>
            </View>
          </View>

          {totalGameAlarms === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="notifications-off-outline" size={28} color={C.border} />
              <Text style={styles.emptyHint}>{t('active.noGameAlarms')}</Text>
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              {liveGameAlarms.map(alarm => (
                <PulsingCard key={`live-${alarm.game_id}`} cardStyle={styles.alarmCard}>
                  <View style={styles.alarmCardLeft}>
                    <LivePill
                      label={t('active.watching')}
                      color={C.orange}
                      bg={C.orangeDim}
                    />
                    <Text style={styles.alarmGame}>{isHebrew ? translateGameName(alarm.game_name ?? '') || t('active.unknownGame') : (alarm.game_name ?? t('active.unknownGame'))}</Text>
                    <Text style={styles.alarmSub}>
                      {gapLabel(alarm.notify_at_start, alarm.threshold, alarm.start_quarter, t)}
                    </Text>
                    <Text style={styles.alarmSub}>
                      {alarm.alert_type === 'alarm' ? t('active.fullAlarm') : t('active.silentMode')}
                    </Text>
                  </View>
                  <TouchableOpacity style={styles.cancelBtn} onPress={() => cancelGameAlarm(alarm)}>
                    <Text style={styles.cancelBtnText}>{t('active.cancel')}</Text>
                  </TouchableOpacity>
                </PulsingCard>
              ))}
              {dbGameAlarms.map(alarm => (
                <View key={`db-${alarm.alarm_id ?? alarm.target_id}`} style={styles.alarmCard}>
                  {(alarm.home_team_id || alarm.away_team_id) && (
                    <View style={styles.alarmTeamLogos}>
                      {alarm.away_team_id ? (
                        <TeamBadge abbreviation={alarm.away_team_id} size={28} uri={alarm.away_logo || undefined} />
                      ) : null}
                      {alarm.home_team_id ? (
                        <TeamBadge abbreviation={alarm.home_team_id} size={28} uri={alarm.home_logo || undefined} />
                      ) : null}
                    </View>
                  )}
                  <View style={styles.alarmCardLeft}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <LivePill label={t('active.saved')} color={C.accentBlue} bg="rgba(77,140,245,0.12)" />
                      {formatGameDate(alarm.game_date, t) && (
                        <View style={styles.dateBadge}>
                          <Text style={styles.dateBadgeText}>{formatGameDate(alarm.game_date, t)}</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.alarmGame}>{isHebrew ? translateGameName(alarm.target_name || '') || alarm.target_id || t('active.unknownGame') : (alarm.target_name || alarm.target_id || t('active.unknownGame'))}</Text>
                    <Text style={styles.alarmSub}>
                      {gapLabel(alarm.notify_at_start, alarm.threshold, alarm.start_quarter ?? 4, t)}
                    </Text>
                  </View>
                  <TouchableOpacity style={styles.cancelBtn} onPress={() => cancelDbAlarm(alarm)}>
                    <Text style={styles.cancelBtnText}>{t('active.delete')}</Text>
                  </TouchableOpacity>
                </View>
              ))}
              {soccerGameAlarms.map(alarm => {
                const details = soccerAlarmDetails(alarm, t);
                return (
                  <View key={`soccer-${alarm.id}`} style={styles.alarmCard}>
                    <View style={styles.alarmCardLeft}>
                      <LivePill
                        label={alarm.is_active ? t('active.watching') : t('active.saved')}
                        color={alarm.is_active ? C.orange : C.accentBlue}
                        bg={alarm.is_active ? C.orangeDim : 'rgba(77,140,245,0.12)'}
                      />
                      <Text style={styles.alarmGame}>{soccerAlarmLabel(alarm.alarm_type, t)}</Text>
                      {(alarm.match_name || alarm.match_id) && (
                        <Text style={styles.alarmSub}>{alarm.match_name ?? alarm.match_id}</Text>
                      )}
                      {details.map((d, i) => (
                        <Text key={i} style={[styles.alarmSub, { color: C.orange, fontWeight: '600' }]}>{d}</Text>
                      ))}
                      <Text style={styles.alarmSub}>
                        {alarm.alert_type === 'alarm' ? t('active.fullAlarm') : t('active.silentMode')}
                      </Text>
                    </View>
                    <TouchableOpacity style={styles.cancelBtn} onPress={() => cancelSoccerAlarm(alarm)}>
                      <Text style={styles.cancelBtnText}>{t('active.delete')}</Text>
                    </TouchableOpacity>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* ── Player Alarms ────────────────────────────────────────────────── */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{t('active.playerAlarms')}</Text>
            <View style={[styles.badge, { backgroundColor: totalPlayerAlarms ? C.orange : C.border }]}>
              <Text style={styles.badgeText}>{totalPlayerAlarms}</Text>
            </View>
          </View>

          {totalPlayerAlarms === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="person-outline" size={28} color={C.border} />
              <Text style={styles.emptyHint}>{t('active.noPlayerAlarms')}</Text>
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              {livePlayerAlarmGroups.map(group => (
                <PulsingCard key={`live-${group[0].player_id}`} cardStyle={styles.alarmCard}>
                  <View style={styles.alarmCardLeft}>
                    <LivePill label={t('active.watching')} color={C.orange} bg={C.orangeDim} />
                    <Text style={styles.alarmGame}>{group[0].player_name ?? t('active.unknownPlayer')}</Text>
                    {group.map((alarm, i) => (
                      <Text key={i} style={styles.alarmSub}>
                        {t(CONDITION_LABEL[alarm.condition] ?? alarm.condition)}
                        {alarm.condition !== 'triple_double' ? ` · ${alarm.pts_threshold ?? '?'} ${t('active.pts')}` : ''}
                      </Text>
                    ))}
                    <Text style={[styles.alarmSub, { marginTop: 1 }]}>{isHebrew ? translateGameName(group[0].game_name ?? '') : (group[0].game_name ?? '')}</Text>
                    <Text style={styles.alarmSub}>
                      {group[0].alert_type === 'alarm' ? t('active.fullAlarm') : t('active.silentMode')}
                    </Text>
                  </View>
                  <TouchableOpacity style={styles.cancelBtn} onPress={() => cancelPlayerAlarm(group)}>
                    <Text style={styles.cancelBtnText}>{t('active.cancel')}</Text>
                  </TouchableOpacity>
                </PulsingCard>
              ))}
              {dbPlayerAlarmGroups.map(group => (
                <View key={`db-${group[0].target_id}`} style={styles.alarmCard}>
                  <View style={styles.alarmCardLeft}>
                    <LivePill label={t('active.saved')} color={C.orange} bg={C.orangeDim} />
                    <Text style={styles.alarmGame}>{group[0].target_name || group[0].target_id || t('active.unknownPlayer')}</Text>
                    {group.map((alarm, i) => (
                      <Text key={i} style={styles.alarmSub}>
                        {(alarm.condition_type ?? '').toLowerCase() === 'triple_double'
                          ? t('active.tripleDoubleWatch')
                          : alarm.start_quarter && alarm.start_quarter > 0
                            ? t('active.ptsBeforeQ', alarm.threshold ?? '?', alarm.start_quarter)
                            : t('active.ptsAnyQ', alarm.threshold ?? '?')}
                      </Text>
                    ))}
                  </View>
                  <TouchableOpacity style={styles.cancelBtn} onPress={() => {
                    showConfirm(t('active.deletePlayer', group[0].target_name || ''), async () => {
                      const token = tokenRef.current;
                      if (!token) return;
                      try {
                        const results = await Promise.all(group.map(alarm =>
                          apiDelete(`/active-monitors/db/${alarm.alarm_id}?user_token=${encodeURIComponent(token)}`)
                        ));
                        const failed = results.find(r => !r.ok);
                        if (failed) throw new Error(`HTTP ${failed.status}`);
                      } catch (e) {
                        // Some may have gone: reload to show what is really left.
                        showFailure(e);
                        load();
                        return;
                      }
                      setData(prev => prev ? {
                        ...prev,
                        db_alarms: prev.db_alarms.filter(a => !group.some(g => g.alarm_id === a.alarm_id)),
                      } : prev);
                    });
                  }}>
                    <Text style={styles.cancelBtnText}>{t('active.delete')}</Text>
                  </TouchableOpacity>
                </View>
              ))}
              {soccerPlayerAlarms.map(alarm => {
                const playerName = (alarm.config?.player_name as string | undefined) ?? alarm.player_id;
                const configSummary = alarm.config ? [
                  alarm.config.goal_alerts && (alarm.config.clutch_only ? t('soccer.alarm.clutchOnly') : t('soccer.alarm.goals')),
                  alarm.config.hat_trick && t('soccer.alarm.hatTrickWatch'),
                  alarm.config.card_watch && [
                    alarm.config.card_yellow && t('soccer.alarm.yellow'),
                    alarm.config.card_red    && t('soccer.alarm.red'),
                  ].filter(Boolean).join('+') + ' ' + t('soccer.alarm.cardWatch'),
                ].filter(Boolean).join(' · ') : '';
                return (
                  <View key={`soccer-p-${alarm.id}`} style={styles.alarmCard}>
                    <View style={styles.alarmCardLeft}>
                      <LivePill
                        label={alarm.is_active ? t('active.watching') : t('active.saved')}
                        color={alarm.is_active ? C.orange : C.accentBlue}
                        bg={alarm.is_active ? C.orangeDim : 'rgba(77,140,245,0.12)'}
                      />
                      <Text style={styles.alarmGame}>{playerName ?? t('active.unknownPlayer')}</Text>
                      {!!configSummary && <Text style={styles.alarmSub}>{configSummary}</Text>}
                      {(alarm.match_name || alarm.match_id) && (
                        <Text style={styles.alarmSub}>{alarm.match_name ?? alarm.match_id}</Text>
                      )}
                      <Text style={styles.alarmSub}>
                        {alarm.alert_type === 'alarm' ? t('active.fullAlarm') : t('active.silentMode')}
                      </Text>
                    </View>
                    <TouchableOpacity style={styles.cancelBtn} onPress={() => cancelSoccerAlarm(alarm)}>
                      <Text style={styles.cancelBtnText}>{t('active.delete')}</Text>
                    </TouchableOpacity>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* ── Global Radar Status ──────────────────────────────────────────── */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('active.globalRadar')}</Text>

          <View style={styles.statusRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowLabel}>{t('active.bgRadar')}</Text>
              <Text style={styles.rowSub}>
                {radar?.running ? t('active.radarRunning') : t('active.radarStopped')}
              </Text>
            </View>
            <View style={[styles.statusDot, { backgroundColor: radar?.running ? C.liveGreen : C.border }]} />
          </View>

          <View style={styles.statusRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowLabel}>{t('active.radarAlerts')}</Text>
              {radar?.enabled ? (
                <>
                  <Text style={styles.rowSub}>{gapLabel(false, radar.max_diff, radar.start_quarter, t)}</Text>
                  <Text style={styles.rowSub}>
                    {(radar.leagues && radar.leagues.length > 0 ? radar.leagues : ['nba'])
                      .map(l => ({ nba: 'NBA', euroleague: 'Euroleague', eurocup: 'EuroCup', bcl: 'BCL', winner_league: 'Winner' }[l] ?? l.toUpperCase()))
                      .join(' · ')}
                  </Text>
                </>
              ) : (
                <Text style={styles.rowSub}>{t('active.radarDisabled')}</Text>
              )}
            </View>
            <View style={[styles.statusDot, { backgroundColor: radar?.enabled ? C.accentBlue : C.border }]} />
          </View>
        </View>

        {/* ── Favorites Summary ────────────────────────────────────────────── */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{t('active.favTracked')}</Text>
            <View style={[styles.badge, { backgroundColor: C.blue }]}>
              <Text style={styles.badgeText}>
                {(data?.favorite_teams.length ?? 0) + Object.keys(data?.favorite_players ?? {}).length + (soccerFavs?.teams.length ?? 0) + (soccerFavs?.players.length ?? 0)}
              </Text>
            </View>
          </View>

          {(data?.favorite_teams ?? []).length === 0 && Object.keys(data?.favorite_players ?? {}).length === 0 && (soccerFavs?.teams ?? []).length === 0 && (soccerFavs?.players ?? []).length === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="star-outline" size={28} color={C.border} />
              <Text style={styles.emptyHint}>{t('active.noFavorites')}</Text>
            </View>
          ) : (
            <>
              {(data?.favorite_teams ?? []).map(team => (
                <View key={team.team_id} style={styles.favItem}>
                  <Text style={styles.favIcon}>🏀</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.favName, team.paused && { color: C.textMuted }]}>{isHebrew ? teamFullToHe(team.team_name) : team.team_name}</Text>
                    <Text style={styles.rowSub}>{gapLabel(team.notify_at_start, team.max_diff, team.start_quarter, t)}</Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => togglePauseFav('teams', team.team_id, team.paused ?? false)}
                    style={[styles.favPauseBtn, team.paused ? styles.favPauseBtnOff : styles.favPauseBtnOn]}
                    accessibilityRole="switch"
                    accessibilityState={{ checked: !team.paused }}
                    accessibilityLabel={t('ux.a11y.alertsFor', isHebrew ? teamFullToHe(team.team_name) : team.team_name)}
                  >
                    <Text style={[styles.favPauseBtnText, { color: team.paused ? C.textMuted : C.liveGreen }]}>{team.paused ? t('active.off') : t('active.on')}</Text>
                  </TouchableOpacity>
                </View>
              ))}
              {Object.entries(data?.favorite_players ?? {}).map(([pid, p]) => (
                <View key={pid} style={styles.favItem}>
                  <Text style={styles.favIcon}>⭐</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.favName, p.paused && { color: C.textMuted }]}>{p.name}</Text>
                    <Text style={styles.rowSub}>
                      {[
                        p.total_pts != null && t('ux.active.pts', p.total_pts),
                        p.early_pts != null && p.early_pts_q != null && t('active.earlyPtsRow', p.early_pts, p.early_pts_q),
                        p.td_watch && t('active.tdWatch'),
                      ].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => togglePauseFav('players', pid, p.paused ?? false)}
                    style={[styles.favPauseBtn, p.paused ? styles.favPauseBtnOff : styles.favPauseBtnOn]}
                    accessibilityRole="switch"
                    accessibilityState={{ checked: !p.paused }}
                    accessibilityLabel={t('ux.a11y.alertsFor', p.name)}
                  >
                    <Text style={[styles.favPauseBtnText, { color: p.paused ? C.textMuted : C.liveGreen }]}>{p.paused ? t('active.off') : t('active.on')}</Text>
                  </TouchableOpacity>
                </View>
              ))}
              {(soccerFavs?.teams ?? []).map(team => (
                <View key={`sf-team-${team.team_id}`} style={styles.favItem}>
                  <Text style={styles.favIcon}>⚽</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.favName, team.paused && { color: C.textMuted }]}>{team.team_name ?? team.team_id}</Text>
                    <Text style={styles.rowSub}>
                      {team.drama_threshold != null ? t('ux.active.dramaMin', team.drama_threshold) : t('ux.active.allAlerts')}
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => removeSoccerFavTeam(team.team_id, team.team_name ?? team.team_id)}
                    style={styles.deleteBtn}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    accessibilityRole="button"
                    accessibilityLabel={t('ux.a11y.removeFav', team.team_name ?? team.team_id)}
                  >
                    <Ionicons name="trash-outline" size={16} color={C.red} />
                  </TouchableOpacity>
                </View>
              ))}
              {(soccerFavs?.players ?? []).map(player => (
                <View key={`sf-player-${player.player_id}`} style={styles.favItem}>
                  <Text style={styles.favIcon}>⭐</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.favName}>{player.player_name ?? player.player_id}</Text>
                    <Text style={styles.rowSub}>⚽ {t('soccer.alarm.tab.player')}</Text>
                  </View>
                </View>
              ))}
            </>
          )}
        </View>

        {/* ── Historical Mode ──────────────────────────────────────────────── */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{t('active.historical')}</Text>
            <View style={[styles.badge, { backgroundColor: hist?.enabled ? C.gold : C.border }]}>
              <Text style={[styles.badgeText, { color: hist?.enabled ? '#000' : C.textMuted }]}>
                {hist?.enabled ? t('active.on') : t('active.off')}
              </Text>
            </View>
          </View>

          {!hist?.enabled ? (
            <View style={styles.emptyState}>
              <Ionicons name="time-outline" size={28} color={C.border} />
              <Text style={styles.emptyHint}>{t('active.historicalOff')}</Text>
            </View>
          ) : activeCategories.length === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="time-outline" size={28} color={C.border} />
              <Text style={styles.emptyHint}>{t('active.historicalNone')}</Text>
            </View>
          ) : (
            activeCategories.map(cat => (
              <View key={cat} style={styles.catItem}>
                <View style={[styles.pillDot, { backgroundColor: C.gold, marginRight: 10 }]} />
                <Text style={styles.catLabel}>{t(cat)}</Text>
              </View>
            ))
          )}
        </View>

        {/* ── Trophy Room ──────────────────────────────────────────────────── */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{t('active.trophy')}</Text>
            <TouchableOpacity
              disabled={trophies.length === 0}
              hitSlop={{ top: 14, bottom: 14, left: 12, right: 12 }}
              onPress={() => showConfirm(t('ux.confirm.clearTrophiesMsg'), async () => {
                await AsyncStorage.removeItem(TROPHY_KEY);
                setTrophies([]);
              }, t('ux.confirm.clearTrophies'), t('ux.confirm.clear'))}
            >
              <Text style={{ color: C.textMuted, fontSize: 11, fontWeight: '700', opacity: trophies.length === 0 ? 0.4 : 1 }}>{t('active.clear')}</Text>
            </TouchableOpacity>
          </View>

          {trophies.length === 0 ? (
            <View style={styles.emptyState}>
              <Text style={{ fontSize: 28 }}>🏆</Text>
              <Text style={styles.emptyHint}>{t('active.trophyEmpty')}</Text>
            </View>
          ) : (
            trophies.map((hit, i) => (
              <View key={i} style={styles.trophyItem}>
                <View style={styles.trophyIconWrap}>
                  <Text style={{ fontSize: 20 }}>🔔</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.trophyTitle}>{hit.title}</Text>
                  <Text style={styles.trophyBody}>{hit.body}</Text>
                  <Text style={styles.trophyTime}>
                    {new Date(hit.receivedAt).toLocaleDateString(t('ux.dateLocale'), {
                      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
                    })}
                  </Text>
                </View>
              </View>
            ))
          )}
        </View>

      </ScrollView>

      {/* ── Delete confirm / failure notice ───────────────────────── */}
      <ConfirmDialog request={dialog} onDismiss={() => setDialog(null)} />

    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

// Letter spacing and italics suit Latin capitals; in Hebrew they pull the
// letters apart and slant them, so Hebrew drops both.
const makeStyles = (C: AppColors, isHebrew: boolean) => StyleSheet.create({
  container: { flex: 1, backgroundColor: C.bg },


  section: {
    marginHorizontal: 14, marginTop: 14,
    backgroundColor: C.card, borderRadius: 18,
    borderWidth: 1, borderColor: C.border, padding: 16,
  },
  sectionHeader: {
    flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 10, fontWeight: '900', color: C.textMuted, letterSpacing: isHebrew ? 0 : 2.5,
  },

  badge: {
    minWidth: 22, height: 22, borderRadius: 11,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6,
  },
  badgeText: { fontSize: 11, fontWeight: '800', color: '#fff' },

  // Default saved card (no pulse)
  alarmCard: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: C.cardAlt, borderRadius: 12,
    borderWidth: 1, borderColor: C.borderMuted,
    padding: 12,
  },
  // Live card — base faint border; bright border pulsed by the native-driver overlay
  alarmCardLive: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: 'rgba(255,107,0,0.04)', borderRadius: 12,
    borderWidth: 1.5, borderColor: 'rgba(255,107,0,0.25)', padding: 12,
  },
  // Absolutely-positioned overlay whose opacity is animated with useNativeDriver: true
  pulsingBorder: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 12, borderWidth: 1.5,
    borderColor: 'rgba(255,107,0,0.85)',
  },
  alarmCardLeft: { flex: 1 },
  alarmTeamLogos: { flexDirection: 'row', alignItems: 'center', gap: 2, marginRight: 10 },
  alarmTeamLogo:  { width: 28, height: 28, resizeMode: 'contain' },
  alarmPlayerHeadshot: { width: 40, height: 40, borderRadius: 20, marginRight: 10 },

  pill: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start',
    borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, marginBottom: 6,
  },
  pillDot: { width: 6, height: 6, borderRadius: 3, marginRight: 5 },
  pillText: { fontSize: 10, fontWeight: '900', letterSpacing: isHebrew ? 0 : 1 },

  alarmGame: { fontSize: 14, fontWeight: '700', color: C.textPrimary },
  alarmSub:  { fontSize: 12, color: C.textMuted, marginTop: 2 },

  dateBadge: {
    paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6,
    backgroundColor: 'rgba(255,107,0,0.12)', borderWidth: 1, borderColor: 'rgba(255,107,0,0.3)',
  },
  dateBadgeText: { fontSize: 11, fontWeight: '700', color: C.orange },

  cancelBtn: {
    paddingHorizontal: 12, paddingVertical: 7,
    backgroundColor: 'rgba(201,8,42,0.15)', borderRadius: 8,
    marginLeft: 12,
  },
  cancelBtnText: { color: C.red, fontSize: 12, fontWeight: '700' },

  statusRow: {
    flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', paddingVertical: 10,
    borderTopWidth: 1, borderColor: C.border,
  },
  rowLabel: { fontSize: 14, color: C.textPrimary, fontWeight: '600' },
  rowSub:   { fontSize: 12, color: C.textMuted, marginTop: 2 },
  statusDot: { width: 10, height: 10, borderRadius: 5 },

  favItem: {
    flexDirection: 'row', alignItems: 'center',
    paddingVertical: 10, borderTopWidth: 1, borderColor: C.border,
  },
  favIcon:     { fontSize: 18, marginRight: 12 },
  favName:     { fontSize: 14, fontWeight: '700', color: C.textPrimary },
  favPauseBtn:     { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, borderWidth: 1, marginLeft: 8 },
  favPauseBtnOn:   { backgroundColor: 'rgba(34,197,94,0.12)', borderColor: 'rgba(34,197,94,0.4)' },
  favPauseBtnOff:  { backgroundColor: 'rgba(150,150,150,0.10)', borderColor: 'rgba(150,150,150,0.3)' },
  favPauseBtnText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  deleteBtn: { padding: 6, marginLeft: 8 },

  catItem: {
    flexDirection: 'row', alignItems: 'center',
    paddingVertical: 8, borderTopWidth: 1, borderColor: C.border,
  },
  catLabel: { fontSize: 13, color: C.textPrimary, fontWeight: '600' },

  emptyState: { alignItems: 'center', paddingVertical: 16, gap: 8 },
  emptyHint:  { color: C.textMuted, fontSize: 13, fontStyle: isHebrew ? 'normal' : 'italic', textAlign: 'center' },

  trophyItem: {
    flexDirection: 'row', alignItems: 'flex-start',
    paddingVertical: 10, borderTopWidth: 1, borderColor: C.border, gap: 12,
  },
  trophyIconWrap: {
    width: 36, height: 36, borderRadius: 10,
    backgroundColor: 'rgba(240,165,0,0.12)',
    alignItems: 'center', justifyContent: 'center',
  },
  trophyTitle: { fontSize: 13, fontWeight: '700', color: C.textPrimary },
  trophyBody:  { fontSize: 12, color: C.textMuted, marginTop: 1 },
  trophyTime:  { fontSize: 10, color: C.border, marginTop: 3, fontWeight: '600' },

  refreshBtn: {
    margin: 16, padding: 14, borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,107,0,0.1)',
    borderWidth: 1, borderColor: 'rgba(255,107,0,0.3)',
  },
  refreshBtnText: { color: C.orange, fontWeight: '800', fontSize: 14, letterSpacing: isHebrew ? 0 : 1 },
});
