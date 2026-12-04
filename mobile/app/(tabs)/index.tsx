import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ALARM_SOUND_KEY, FCM_TOKEN_KEY } from '../../constants/storage-keys';
import * as Haptics from 'expo-haptics';
import messaging from '@react-native-firebase/messaging';
import notifee, { AndroidImportance, AndroidCategory, AndroidVisibility } from '@notifee/react-native';
import { registerStopHandler } from '../../alarmSoundHandler';
import { NativeModules } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTheme, type AppColors } from '../../context/ThemeContext';
import { useLanguage } from '../../context/LanguageContext';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  RefreshControl,
  Image,
  LayoutAnimation,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  UIManager,
  View,
} from 'react-native';

import Slider from '@react-native-community/slider';
import { BasketballToggle } from '../../components/basketball-toggle';
import { TeamBadge } from '../../components/TeamBadge';


import { SafeAreaView } from 'react-native-safe-area-context';

import { SkeletonGameCard } from '../../components/skeleton-card';
import { SERVER_URL } from '../../config';
import { teamAbbrToHe } from '../../utils/teamNames';

// Enable LayoutAnimation on Android
if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const REGISTER_TOKEN_URL = `${SERVER_URL}/register-token`;

// ─── League definitions ───────────────────────────────────────────────────────

const LEAGUES = [
  { id: 'nba',          label: 'NBA' },
  { id: 'euroleague',   label: 'Euroleague' },
  { id: 'eurocup',      label: 'EuroCup' },
  { id: 'bcl',          label: 'BCL' },
  { id: 'winner_league', label: 'Winner' },
] as const;

type LeagueId = typeof LEAGUES[number]['id'];

// ─── Notification setup ───────────────────────────────────────────────────────

const ALARM_CHANNEL = 'classic_alarm';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getTeams(event: any) {
  const competitors = event?.competitions?.[0]?.competitors ?? [];
  const away = competitors.find((c: any) => c.homeAway === 'away') ?? competitors[0] ?? {};
  const home = competitors.find((c: any) => c.homeAway === 'home') ?? competitors[1] ?? {};
  return { home, away };
}

/** Parse the ISO UTC date from ESPN and return { localTime, usDetail } strings. */
function getGameTimes(item: any): { localTime: string; usDetail: string } | null {
  const isoDate: string | undefined = item?.date;
  const detail: string | undefined  = item?.status?.type?.detail;
  if (!isoDate) return null;
  try {
    const d = new Date(isoDate);
    if (isNaN(d.getTime())) return null;
    const localTime = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    return { localTime, usDetail: detail ?? '' };
  } catch {
    return null;
  }
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface BroadcastInfo {
  channel_name: string;
  channel_icon: string;
  is_free:      boolean;
  is_live:      boolean;
}

// ─── GameCard ─────────────────────────────────────────────────────────────────

function GameCard({
  item,
  onPress,
  favoriteTeamIds,
  broadcasts,
  watchScore,
  noSpoiler,
}: {
  item: any;
  onPress: () => void;
  favoriteTeamIds: Set<string>;
  broadcasts: BroadcastInfo[];
  watchScore?: number | null;
  noSpoiler?: boolean;
}) {
  const { colors: C } = useTheme();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, isHebrew } = useLanguage();
  const { home, away } = getTeams(item);
  const state: string  = item?.status?.type?.state ?? 'pre';
  const isLive       = state === 'in';
  const isFinal      = state === 'post';
  const isScheduled  = !isLive && !isFinal;
  const showScore    = isLive || isFinal;
  const gameTimes    = isScheduled ? getGameTimes(item) : null;

  const homeId = home?.team?.id?.toString() ?? '';
  const awayId = away?.team?.id?.toString() ?? '';
  const homeStarred = homeId ? favoriteTeamIds.has(homeId) : false;
  const awayStarred = awayId ? favoriteTeamIds.has(awayId) : false;

  // Pulsing live dot
  const dotOpacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!isLive) return;
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(dotOpacity, { toValue: 0.25, duration: 700, useNativeDriver: true }),
        Animated.timing(dotOpacity, { toValue: 1,    duration: 700, useNativeDriver: true }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [isLive]);

  return (
    <TouchableOpacity style={styles.gameCard} onPress={onPress} activeOpacity={0.75}>
      <View style={styles.cardHeader}>
        {isLive ? (
          <View style={styles.liveBadge}>
            <Animated.View style={[styles.liveDot, { opacity: dotOpacity }]} />
            <Text style={styles.liveText}>{t('status.live')}</Text>
          </View>
        ) : (
          <View style={styles.statusBadge}>
            <Text style={styles.statusBadgeText}>{isFinal ? t('status.final') : t('status.scheduled')}</Text>
          </View>
        )}

        {gameTimes ? (
          <View style={styles.timesBlock}>
            <Text style={styles.localTime}>{gameTimes.localTime}</Text>
            <Text style={styles.usTime} numberOfLines={1}>{gameTimes.usDetail}</Text>
          </View>
        ) : (
          <Text style={styles.statusDetail}>{item.status?.type?.detail}</Text>
        )}
      </View>

      <View style={styles.teamsRow}>
        <View style={styles.teamBlock}>
          <TeamBadge abbreviation={away?.team?.abbreviation ?? ''} size={56} />
          <Text style={styles.teamAbbr}>{isHebrew ? teamAbbrToHe(away?.team?.abbreviation ?? '') : (away?.team?.abbreviation ?? '?')}</Text>
          {showScore && <Text style={styles.scoreText}>{(noSpoiler && isFinal) ? '—' : (away?.score ?? '—')}</Text>}
          {awayStarred ? <Text style={styles.starBtnActive}>★</Text> : null}
        </View>

        <View style={styles.vsDivider}>
          <Text style={styles.vsText}>VS</Text>
          {isFinal && watchScore != null && (
            <View style={[styles.watchScoreBadge, {
              backgroundColor: watchScore >= 8 ? 'rgba(34,197,94,0.15)' : watchScore >= 5 ? 'rgba(255,107,0,0.15)' : 'rgba(107,138,173,0.12)',
              borderColor:     watchScore >= 8 ? '#22c55e'              : watchScore >= 5 ? '#FF6B00'              : '#4a6580',
            }]}>
              <Text style={[styles.watchScoreText, {
                color: watchScore >= 8 ? '#22c55e' : watchScore >= 5 ? '#FF6B00' : '#6b8aad',
              }]}>{watchScore.toFixed(1)}</Text>
            </View>
          )}
        </View>

        <View style={styles.teamBlock}>
          <TeamBadge abbreviation={home?.team?.abbreviation ?? ''} size={56} />
          <Text style={styles.teamAbbr}>{isHebrew ? teamAbbrToHe(home?.team?.abbreviation ?? '') : (home?.team?.abbreviation ?? '?')}</Text>
          {showScore && <Text style={styles.scoreText}>{(noSpoiler && isFinal) ? '—' : (home?.score ?? '—')}</Text>}
          {homeStarred ? <Text style={styles.starBtnActive}>★</Text> : null}
        </View>
      </View>

      {broadcasts.length > 0 && (
        <View style={styles.broadcastRow}>
          <Ionicons name="tv-outline" size={11} color={C.textMuted} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', gap: 5 }}>
              {broadcasts.slice(0, 4).map((bc, i) => (
                <View key={i} style={[styles.broadcastPill, bc.is_free && styles.broadcastPillFree]}>
                  {!!bc.channel_icon && (
                    <Image source={{ uri: bc.channel_icon }} style={styles.broadcastChannelIcon} />
                  )}
                  <Text
                    style={[styles.broadcastChannelName, bc.is_live && { color: C.liveGreen }]}
                    numberOfLines={1}
                  >
                    {bc.channel_name}
                  </Text>
                  <Text style={bc.is_free ? styles.broadcastBadgeFree : styles.broadcastBadgePaid}>
                    {bc.is_free ? 'FREE' : '$'}
                  </Text>
                </View>
              ))}
            </View>
          </ScrollView>
        </View>
      )}
    </TouchableOpacity>
  );
}

// ─── Shared token helpers (used by HomeScreen) ────────────────────────────────

/**
 * Set up Notifee channels and get the FCM push token.
 * Creates/recreates the alarm channel on every call so Android picks up
 * any channel config changes (Android caches channel settings otherwise).
 */
async function setupNotifee(): Promise<string | undefined> {
  try {
    if (Platform.OS === 'android') {
      const savedSound = (await AsyncStorage.getItem(ALARM_SOUND_KEY).catch(() => null)) ?? 'classic_alarm';
      // Notifee creates the base channel, then the native module overwrites it
      // with AudioAttributes.USAGE_ALARM so the sound plays even in vibrate mode.
      await notifee.deleteChannel(ALARM_CHANNEL).catch(() => {});
      await notifee.createChannel({
        id:         ALARM_CHANNEL,
        name:       'Classic Alarm',
        sound:      savedSound,
        importance: AndroidImportance.HIGH,
        bypassDnd:  true,
        visibility: AndroidVisibility.PUBLIC,
        vibration:  true,
        vibrationPattern: [100, 300, 200, 400],
      });
      // Patch channel to use STREAM_ALARM — bypasses vibrate/ringer-off mode
      await NativeModules.AlarmChannel?.patchChannel(ALARM_CHANNEL, savedSound);
    }

    const permission = await notifee.requestPermission();
    if (permission.authorizationStatus < 1) {
      console.warn('[Notifee] Notification permission denied');
      return undefined;
    }

    const token = await messaging().getToken();
    return token;
  } catch (error: any) {
    console.error('[Notifee] Setup error:', error?.message ?? error);
    return undefined;
  }
}

/**
 * Send the token to the Render server.
 * Always uses the hardcoded REGISTER_TOKEN_URL, never SERVER_URL,
 * so it works even when SERVER_URL points to localhost during dev.
 */
async function sendTokenToServer(token: string): Promise<boolean> {
  try {
    const resp = await fetch(REGISTER_TOKEN_URL, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ push_token: token, sound_channel: ALARM_CHANNEL }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

// ─── HomeScreen ───────────────────────────────────────────────────────────────

export default function HomeScreen() {
  const router = useRouter();
  useEffect(() => { router.replace('/feed' as any); }, []);

  const { colors: C, noSpoiler } = useTheme();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, isHebrew } = useLanguage();

  // ── Date navigation ──────────────────────────────────────────────
  const [selectedDate, setSelectedDate] = useState<Date>(() => {
    const now = new Date();
    const eastern = new Date(now.getTime() - 5 * 60 * 60 * 1000);
    return new Date(eastern.getUTCFullYear(), eastern.getUTCMonth(), eastern.getUTCDate());
  });

  const toDateStr = (d: Date): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}${m}${day}`;
  };

  const todayDate = (): Date => {
    const now = new Date();
    const eastern = new Date(now.getTime() - 5 * 60 * 60 * 1000);
    return new Date(eastern.getUTCFullYear(), eastern.getUTCMonth(), eastern.getUTCDate());
  };

  const isToday = (d: Date): boolean => toDateStr(d) === toDateStr(todayDate());

  const dayOffset = (d: Date): number => {
    const today = todayDate();
    return Math.round((d.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  };

  const dateLabelFor = (d: Date): string => {
    const dStr = toDateStr(d);
    const today = todayDate();
    if (dStr === toDateStr(today)) return t('home.today');
    const tom = new Date(today); tom.setDate(today.getDate() + 1);
    const yest = new Date(today); yest.setDate(today.getDate() - 1);
    if (dStr === toDateStr(tom)) return t('home.tomorrow');
    if (dStr === toDateStr(yest)) return t('home.yesterday');
    return d.toLocaleDateString(isHebrew ? 'he-IL' : 'en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  };

  const shiftDate = (days: number) =>
    setSelectedDate(prev => {
      const next = new Date(prev);
      next.setDate(prev.getDate() + days);
      return next;
    });

  // ── League filter ─────────────────────────────────────────────────
  const [selectedLeague, setSelectedLeague] = useState<LeagueId>('nba');
  const selectedLeagueRef = useRef<LeagueId>('nba');

  // ── Games state ───────────────────────────────────────────────────
  const [games, setGames]       = useState<any[]>([]);
  const [loading, setLoading]   = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState(false);
  const [expoPushToken, setExpoPushToken] = useState('');

  // ── Favorites state ───────────────────────────────────────────────
  const [favoriteTeamIds, setFavoriteTeamIds]     = useState<Set<string>>(new Set());
  const [favoritePlayerIds, setFavoritePlayerIds] = useState<Set<string>>(new Set());

  // ── Broadcast (EPG) state ─────────────────────────────────────────
  const [broadcasts, setBroadcasts] = useState<Record<string, BroadcastInfo[]>>({});

  // ── Watch scores ──────────────────────────────────────────────────
  const [watchScores, setWatchScores] = useState<Record<string, Record<string, number>>>({});

  // ── Info modal (replaces system alert() for confirmations & errors) ─
  const [infoModal, setInfoModal] = useState<{ visible: boolean; title: string; message: string }>(
    { visible: false, title: '', message: '' },
  );
  const showInfo = (title: string, message: string) =>
    setInfoModal({ visible: true, title, message });
  const hideInfo = () =>
    setInfoModal(prev => ({ ...prev, visible: false }));

  // ── Modal / alarm tab state ───────────────────────────────────────
  const [selectedGame, setSelectedGame] = useState<any>(null);
  const [alarmTab, setAlarmTab]         = useState<'game' | 'player' | 'boxscore'>('game');

  // ── Boxscore state ────────────────────────────────────────────────
  const [boxscore, setBoxscore]         = useState<any[] | null>(null);
  const boxscoreRefreshRef              = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── Alert type ────────────────────────────────────────────────────
  const [alertType, setAlertType] = useState<'alarm' | 'silent'>('alarm');

  // ── Game alarm state ──────────────────────────────────────────────
  const [maxDiff, setMaxDiff]           = useState(5);
  const [startQuarter, setStartQuarter] = useState('4');
  const [noCondition, setNoCondition]   = useState(false);

  // ── Player alarm state ────────────────────────────────────────────
  const [teams, setTeams]                   = useState<any[]>([]);
  const [rosterLoading, setRosterLoading]   = useState(false);
  const [selectedPlayer, setSelectedPlayer] = useState<any>(null);
  // Multi-condition toggles (each fires independently)
  const [ptsGoalEnabled,    setPtsGoalEnabled]    = useState(true);
  const [ptsGoalThreshold,  setPtsGoalThreshold]  = useState(25);
  const [ptsEarlyEnabled,   setPtsEarlyEnabled]   = useState(false);
  const [earlyPtsThreshold, setEarlyPtsThreshold] = useState(15);
  const [earlyQuarter,      setEarlyQuarter]      = useState('3');
  const [tdWatchEnabled,    setTdWatchEnabled]    = useState(false);


  // ── Load favorites from server settings ──────────────────────────
  // token must be passed explicitly — never call without it or star
  // indicators will show another user's (or no user's) favorites.
  const loadFavorites = async (token: string) => {
    if (!token) return;
    try {
      const resp = await fetch(`${SERVER_URL}/settings?user_token=${encodeURIComponent(token)}`);
      if (!resp.ok) return;
      const prefs = await resp.json();
      setFavoriteTeamIds(new Set((prefs.FavoriteTeams ?? []).map((t: any) => t.team_id)));
      setFavoritePlayerIds(new Set(Object.keys(prefs.FavoritePlayers ?? {})));
    } catch (e) {
      console.error('loadFavorites error:', e);
    }
  };

  // ── Fetch games ──────────────────────────────────────────────────
  const fetchGames = async (silent = false, dateOverride?: Date, leagueOverride?: LeagueId) => {
    if (!silent) setLoading(true);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const dateStr = toDateStr(dateOverride ?? selectedDate);
    const league = leagueOverride ?? selectedLeagueRef.current;
    try {
      const resp = await fetch(`${SERVER_URL}/games?date=${dateStr}&league=${encodeURIComponent(league)}`, { signal: controller.signal });
      if (!resp.ok) throw new Error(`Server returned ${resp.status}`);
      const data = await resp.json();
      setGames(data.games || []);
      setFetchError(false);
      // Server recovered — stop auto-retry if running
      if (gamesRetryRef.current) {
        clearInterval(gamesRetryRef.current);
        gamesRetryRef.current = null;
      }
    } catch (error) {
      console.error('Games fetch error:', error);
      if (!silent) setFetchError(true);
      // Auto-retry every 15s until the server responds
      if (!gamesRetryRef.current) {
        gamesRetryRef.current = setInterval(() => fetchGames(true), 15_000);
      }
    } finally {
      clearTimeout(timer);
      if (!silent) setLoading(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await fetchGames(false);
    setRefreshing(false);
  };

  const onLeagueChange = (leagueId: LeagueId) => {
    setSelectedLeague(leagueId);
    selectedLeagueRef.current = leagueId;
    fetchGames(false, selectedDate, leagueId);
  };

  // ── Load roster + boxscore ───────────────────────────────────────
  const loadRoster = async () => {
    if (!selectedGame) return;
    setRosterLoading(true);
    try {
      const leagueParam = selectedGame.league ? `&league=${encodeURIComponent(selectedGame.league)}` : '';
      const resp = await fetch(`${SERVER_URL}/game-summary?gameId=${selectedGame.id}&date=${toDateStr(selectedDate)}${leagueParam}`);
      if (!resp.ok) throw new Error(`Server returned ${resp.status}`);
      const data = await resp.json();
      setTeams(data.teams || []);
      setBoxscore(data.boxscore ?? null);
    } catch (error) {
      console.error('Roster fetch error:', error);
      setTeams([]);
      setBoxscore(null);
    } finally {
      setRosterLoading(false);
    }
  };

  // Auto-refresh boxscore every 30s while modal is open and game is live
  useEffect(() => {
    const isLive = selectedGame?.status?.type?.state === 'in';
    if (selectedGame && isLive) {
      boxscoreRefreshRef.current = setInterval(async () => {
        try {
          const leagueParam = selectedGame.league ? `&league=${encodeURIComponent(selectedGame.league)}` : '';
          const resp = await fetch(`${SERVER_URL}/game-summary?gameId=${selectedGame.id}&date=${toDateStr(selectedDate)}${leagueParam}`);
          if (resp.ok) {
            const data = await resp.json();
            setBoxscore(data.boxscore ?? null);
          }
        } catch {}
      }, 30_000);
    }
    return () => {
      if (boxscoreRefreshRef.current) {
        clearInterval(boxscoreRefreshRef.current);
        boxscoreRefreshRef.current = null;
      }
    };
  }, [selectedGame?.id]);

  // ── Alarm audio helpers (native MediaPlayer via AlarmChannelModule) ──
  const playAlarmSound = async () => {
    const sound = (await AsyncStorage.getItem(ALARM_SOUND_KEY).catch(() => null)) ?? 'classic_alarm';
    NativeModules.AlarmChannel?.startAlarmSound(sound);
  };

  const stopAlarmSound = () => {
    NativeModules.AlarmChannel?.stopAlarmSound();
  };

  // ── Startup effect ────────────────────────────────────────────────
  const retryIntervalRef   = useRef<ReturnType<typeof setInterval> | null>(null);
  const gamesRetryRef      = useRef<ReturnType<typeof setInterval> | null>(null);
  const selectedDateRef    = useRef<Date>(selectedDate);

  useEffect(() => {
    // Set up Notifee channels + get FCM token, then register with server
    setupNotifee().then(async (token: string | undefined) => {
      if (!token) return;
      setExpoPushToken(token);
      // Persist token so _layout.tsx can read it as `old_token` when FCM rotates.
      AsyncStorage.setItem(FCM_TOKEN_KEY, token).catch(() => {});
      // Load favorites only after the token is known so we fetch the correct user's data.
      loadFavorites(token);
      const success = await sendTokenToServer(token);
      if (!success) {
        retryIntervalRef.current = setInterval(async () => {
          const ok = await sendTokenToServer(token);
          if (ok) {
            clearInterval(retryIntervalRef.current!);
            retryIntervalRef.current = null;
          }
        }, 30_000);
      }
    });

    fetchGames();

    // Fetch TV broadcast info (non-blocking, best-effort)
    fetch(`${SERVER_URL}/epg/all`)
      .then(r => r.json())
      .then(d => setBroadcasts(d.broadcasts ?? {}))
      .catch(() => {});

    // Foreground: FCM data message arrives while app is open → display via Notifee
    const unsubMessage = messaging().onMessage(async remoteMessage => {
      const data = remoteMessage.data ?? {};
      if (data.alert_type === 'alarm') {
        const savedSound = (await AsyncStorage.getItem(ALARM_SOUND_KEY).catch(() => null)) ?? 'classic_alarm';
        await notifee.displayNotification({
          title: String(data.title ?? 'NBA Alarm'),
          body:  String(data.body  ?? ''),
          data:  { alert_type: 'alarm' },
          android: {
            channelId:        String(data.channel_id ?? ALARM_CHANNEL),
            sound:            savedSound,
            importance:       AndroidImportance.HIGH,
            category:         AndroidCategory.ALARM,
            visibility:       AndroidVisibility.PUBLIC,
            pressAction:      { id: 'default' },
            actions:          [{ title: 'DISMISS', pressAction: { id: 'dismiss' } }],
          },
        });
        playAlarmSound();
      } else {
        // Silent mode — regular notification, no sound
        await notifee.createChannel({ id: 'silent', name: 'Silent Updates', importance: AndroidImportance.DEFAULT });
        await notifee.displayNotification({
          title: String(data.title ?? 'NBA Update'),
          body:  String(data.body  ?? ''),
          data:  { alert_type: 'silent' },
          android: {
            channelId:   'silent',
            importance:  AndroidImportance.DEFAULT,
            pressAction: { id: 'default' },
          },
        });
      }
    });

    // Register stop handler so _layout.tsx can stop the alarm sound on DISMISS
    registerStopHandler(stopAlarmSound);

    // 60-second live-score auto-refresh (today only)
    const refreshInterval = setInterval(() => {
      const cur = selectedDateRef.current;
      if (isToday(cur)) fetchGames(true, cur, selectedLeagueRef.current);
    }, 60_000);

    return () => {
      unsubMessage();
      clearInterval(refreshInterval);
      if (retryIntervalRef.current) clearInterval(retryIntervalRef.current);
      if (gamesRetryRef.current) clearInterval(gamesRetryRef.current);
    };
  }, []);

  // Keep ref in sync so the 60s interval always sees the current date
  useEffect(() => {
    selectedDateRef.current = selectedDate;
  }, [selectedDate]);

  // Re-fetch when selected date changes
  useEffect(() => {
    fetchGames(false, selectedDate, selectedLeagueRef.current);
  }, [selectedDate]);


  // Fetch watch scores for current date+league (only matters for finished games)
  useEffect(() => {
    const dateStr = toDateStr(selectedDate);
    const cacheKey = `${dateStr}_${selectedLeague}`;
    fetch(`${SERVER_URL}/watch-scores?date=${dateStr}&league=${encodeURIComponent(selectedLeague)}`)
      .then(r => r.json())
      .then(data => {
        const raw: Record<string, { score: number }> = data.scores ?? {};
        const flat: Record<string, number> = {};
        for (const [key, val] of Object.entries(raw)) flat[key] = val.score;
        setWatchScores(prev => ({ ...prev, [cacheKey]: flat }));
      })
      .catch(() => {});
  }, [selectedDate, selectedLeague]);

  // Auto-load roster when switching to player tab
  useEffect(() => {
    if (alarmTab === 'player' && selectedGame && teams.length === 0 && !rosterLoading) {
      loadRoster();
    }
  }, [alarmTab, selectedGame]);

  // ── Close modal helper ────────────────────────────────────────────
  const closeModal = () => {
    setSelectedGame(null);
    setAlarmTab('game');
    setAlertType('alarm');
    setNoCondition(false);
    setTeams([]);
    setBoxscore(null);
    setSelectedPlayer(null);
    setPtsGoalEnabled(true);
    setPtsGoalThreshold(25);
    setPtsEarlyEnabled(false);
    setEarlyPtsThreshold(15);
    setEarlyQuarter('3');
    setTdWatchEnabled(false);
  };

  // ── Start game alarm ─────────────────────────────────────────────
  const startGameMonitoring = async () => {
    if (!selectedGame) return;
    // Re-fetch token before sending alarm (ensures server has latest token)
    const freshToken = expoPushToken || (await messaging().getToken().catch(() => '')) || '';
    if (!freshToken) {
      showInfo(t('settings.notReady'), t('settings.notReadyMsg'));
      return;
    }
    if (freshToken !== expoPushToken) {
      setExpoPushToken(freshToken);
      sendTokenToServer(freshToken);
    }
    const { home: gameHome, away: gameAway } = getTeams(selectedGame);
    try {
      const response = await fetch(`${SERVER_URL}/start-alarm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          game_id:       selectedGame.id,
          game_name:     selectedGame.name,
          max_diff:        maxDiff,
          start_quarter:   parseInt(startQuarter, 10),
          notify_at_start: noCondition,
          push_token:      freshToken,
          sound_channel:   ALARM_CHANNEL,
          alert_type:      alertType,
          home_team_id:    gameHome?.team?.abbreviation ?? '',
          away_team_id:    gameAway?.team?.abbreviation ?? '',
          game_date:       toDateStr(selectedDate),
        }),
      });
      if (response.ok) {

        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        showInfo(t('alarm.alarmSet'), t('alarm.watchingGame', selectedGame.name));
      } else {
        showInfo(t('alarm.serverError'), t('alarm.serverErrorMsg'));
      }
    } catch {
      showInfo(t('alarm.connectionError'), t('alarm.connectionErrorMsg'));
    } finally {
      closeModal();
    }
  };

  // ── Start player alarm ───────────────────────────────────────────
  const startPlayerMonitoring = async () => {
    if (!selectedGame || !selectedPlayer) return;
    if (!ptsGoalEnabled && !ptsEarlyEnabled && !tdWatchEnabled) {
      showInfo(t('alarm.noCondition'), t('alarm.noConditionMsg'));
      return;
    }
    const freshToken = expoPushToken || (await messaging().getToken().catch(() => '')) || '';
    if (!freshToken) {
      showInfo(t('settings.notReady'), t('settings.notReadyMsg'));
      return;
    }
    if (freshToken !== expoPushToken) {
      setExpoPushToken(freshToken);
      sendTokenToServer(freshToken);
    }

    // Build the list of enabled conditions — each fires independently
    const conditions: Array<{
      condition: string; pts_threshold: number; quarter_deadline: number;
      condition_type: string; threshold: number; start_quarter: number;
    }> = [];
    if (ptsGoalEnabled) conditions.push({
      condition: 'pts_goal', pts_threshold: ptsGoalThreshold, quarter_deadline: 0,
      condition_type: 'points', threshold: ptsGoalThreshold, start_quarter: 0,
    });
    if (ptsEarlyEnabled) conditions.push({
      condition: 'pts_early', pts_threshold: earlyPtsThreshold, quarter_deadline: parseInt(earlyQuarter, 10),
      condition_type: 'points', threshold: earlyPtsThreshold, start_quarter: parseInt(earlyQuarter, 10),
    });
    if (tdWatchEnabled) conditions.push({
      condition: 'triple_double', pts_threshold: 0, quarter_deadline: 0,
      condition_type: 'triple_double', threshold: 0, start_quarter: 0,
    });

    try {
      let successCount = 0;
      for (const cond of conditions) {
        const response = await fetch(`${SERVER_URL}/start-player-alarm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            game_id:          selectedGame.id,
            game_name:        selectedGame.name,
            player_id:        selectedPlayer.id,
            player_name:      selectedPlayer.name,
            push_token:       freshToken,
            sound_channel:    ALARM_CHANNEL,
            condition:        cond.condition,
            pts_threshold:    cond.pts_threshold,
            quarter_deadline: cond.quarter_deadline,
            alert_type:       alertType,
            game_date:        toDateStr(selectedDate),
          }),
        });
        if (!response.ok) continue;
        successCount++;
      }

      if (successCount > 0) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        showInfo(t('alarm.alarmSet'), t('alarm.conditionsActive', successCount, successCount > 1 ? 's' : '', selectedPlayer.name));
      } else {
        showInfo(t('alarm.serverError'), t('alarm.serverErrorMsg'));
      }
    } catch {
      showInfo(t('alarm.connectionError'), t('alarm.connectionErrorMsg'));
    } finally {
      closeModal();
    }
  };

  // ─── Render ───────────────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={styles.container}>
      {/* Header */}
      <Text style={styles.header}>{t('home.title')}</Text>

      {/* Date navigation strip */}
      <View style={styles.dateStrip}>
        <TouchableOpacity
          style={styles.dateArrow}
          onPress={() => shiftDate(-1)}
          disabled={dayOffset(selectedDate) <= -3}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Ionicons name="chevron-back" size={22} color={dayOffset(selectedDate) <= -3 ? C.border : C.accentBlue} />
        </TouchableOpacity>

        <TouchableOpacity onPress={() => setSelectedDate(todayDate())} activeOpacity={0.7}>
          <Text style={styles.dateLabel}>{dateLabelFor(selectedDate)}</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.dateArrow}
          onPress={() => shiftDate(1)}
          disabled={dayOffset(selectedDate) >= 7}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Ionicons name="chevron-forward" size={22} color={dayOffset(selectedDate) >= 7 ? C.border : C.accentBlue} />
        </TouchableOpacity>
      </View>

      {/* League filter pills */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.leaguePillsContainer}
        style={styles.leaguePillsScroll}
      >
        {LEAGUES.map(lg => (
          <TouchableOpacity
            key={lg.id}
            style={[styles.leaguePill, selectedLeague === lg.id && styles.leaguePillActive]}
            onPress={() => onLeagueChange(lg.id)}
          >
            <Text style={[styles.leaguePillText, selectedLeague === lg.id && styles.leaguePillTextActive]}>
              {lg.label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* Game list label */}
      <Text style={[styles.sectionLabel, { paddingHorizontal: 16, marginBottom: 8 }]}>
        {isToday(selectedDate) ? t('home.todaysGames') : t('home.dateGames')}
      </Text>

      {loading ? (
        <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
          {[0, 1, 2, 3].map(i => <SkeletonGameCard key={i} />)}
        </ScrollView>
      ) : fetchError && games.length === 0 ? (
        <View style={styles.centeredMessage}>
          <Ionicons name="wifi-outline" size={56} color="#30363d" style={{ marginBottom: 16 }} />
          <Text style={styles.emptyTitle}>{t('home.connectionError')}</Text>
          <Text style={styles.emptyText}>{t('home.connectionErrorSub')}</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={() => fetchGames()}>
            <Text style={styles.retryBtnText}>{t('home.retry')}</Text>
          </TouchableOpacity>
        </View>
      ) : games.length === 0 ? (
        <View style={styles.centeredMessage}>
          <Ionicons name="basketball-outline" size={56} color="#30363d" style={{ marginBottom: 16 }} />
          <Text style={styles.emptyTitle}>{t('home.noGames')}</Text>
          <Text style={styles.emptyText}>{t('home.noGamesSub')}</Text>
        </View>
      ) : (
        <FlatList
          data={games}
          keyExtractor={(item: any) => item.id.toString()}
          renderItem={({ item }: { item: any }) => {
            const { home, away } = getTeams(item);
            const homeAbbr = home?.team?.abbreviation ?? '';
            const awayAbbr = away?.team?.abbreviation ?? '';
            const dateStr = toDateStr(selectedDate);
            const wsKey = `${homeAbbr}_${awayAbbr}`;
            const score = watchScores[`${dateStr}_${selectedLeague}`]?.[wsKey] ?? null;
            return (
              <GameCard
                item={item}
                onPress={() => {
                  setSelectedGame(item);
                  if (item?.status?.type?.state === 'post') setAlarmTab('boxscore');
                }}
                favoriteTeamIds={favoriteTeamIds}
                broadcasts={broadcasts[item.id] ?? []}
                watchScore={score}
                noSpoiler={noSpoiler}
              />
            );
          }}
          contentContainerStyle={{ paddingBottom: 24 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#4d8cf5" />}
        />
      )}

      {/* ── Alarm Modal ── */}
      <Modal visible={!!selectedGame} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: 8 }}
          >

            {/* Header row with X button */}
            <View style={styles.modalHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalSubtitle}>{t('alarm.setAlarmFor')}</Text>
                <Text style={styles.modalGameName}>{selectedGame?.name}</Text>
              </View>
              <TouchableOpacity onPress={closeModal} style={styles.modalCloseBtn}>
                <Ionicons name="close" size={22} color={C.textMuted} />
              </TouchableOpacity>
            </View>

            {/* Alert type toggle + tabs — hidden for finished games */}
            {selectedGame?.status?.type?.state !== 'post' && (
              <>
                <View style={styles.alertTypeRow}>
                  {(['alarm', 'silent'] as const).map(type => (
                    <TouchableOpacity
                      key={type}
                      style={[styles.alertTypeBtn, alertType === type && styles.alertTypeBtnActive]}
                      onPress={() => setAlertType(type)}
                    >
                      <Text style={styles.alertTypeIcon}>{type === 'alarm' ? '🚨' : '🔕'}</Text>
                      <Text style={[styles.alertTypeText, alertType === type && styles.alertTypeTextActive]}>
                        {type === 'alarm' ? t('alarm.alarm') : t('alarm.silent')}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <View style={styles.alarmTabs}>
                  {(['game', 'player', 'boxscore'] as const).map(tab => (
                    <TouchableOpacity
                      key={tab}
                      style={[styles.alarmTab, alarmTab === tab && styles.alarmTabActive]}
                      onPress={() => setAlarmTab(tab)}
                    >
                      <Text style={[styles.alarmTabText, alarmTab === tab && styles.alarmTabTextActive]}>
                        {tab === 'game' ? t('alarm.gameAlarm') : tab === 'player' ? t('alarm.playerAlarm') : 'Boxscore'}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </>
            )}

            {/* ── Game Alarm tab ── */}
            {alarmTab === 'game' && (
              <>
                {/* No-condition toggle */}
                <View style={styles.noCondRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.inputLabel}>{t('alarm.anyScore')}</Text>
                    <Text style={styles.noCondSub}>{t('alarm.anyScoreSub')}</Text>
                  </View>
                  <BasketballToggle value={noCondition} onValueChange={setNoCondition} />
                </View>

                {!noCondition && (
                  <>
                    <View style={styles.sliderRow}>
                      <Text style={styles.inputLabel}>{t('alarm.maxPointDiff')}</Text>
                      <Text style={styles.sliderValue}>{maxDiff}</Text>
                    </View>
                    <Slider
                      style={styles.slider}
                      minimumValue={1} maximumValue={25} step={1}
                      value={maxDiff}
                      onValueChange={setMaxDiff}
                      minimumTrackTintColor={C.orange}
                      maximumTrackTintColor={C.border}
                      thumbTintColor={C.orange}
                    />
                  </>
                )}

                <Text style={styles.inputLabel}>{t('alarm.startFrom')}</Text>
                <View style={styles.quarterRow}>
                  {['1', '2', '3', '4', '5'].map(q => (
                    <TouchableOpacity
                      key={q}
                      style={[styles.quarterButton, startQuarter === q && styles.quarterButtonActive]}
                      onPress={() => setStartQuarter(q)}
                    >
                      <Text style={[styles.quarterText, startQuarter === q && styles.quarterTextActive]}>
                        {q === '5' ? "Last 5'" : `Q${q}`}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <TouchableOpacity style={styles.startButton} onPress={startGameMonitoring}>
                  <Text style={styles.startButtonText}>{t('alarm.setAlarm')}</Text>
                </TouchableOpacity>
              </>
            )}

            {/* ── Player Alarm tab ── */}
            {alarmTab === 'player' && (
              <>
                {rosterLoading ? (
                  <View style={styles.rosterLoading}>
                    <ActivityIndicator color="#4d8cf5" />
                    <Text style={styles.rosterLoadingText}>{t('alarm.selectPlayer')}</Text>
                  </View>
                ) : teams.length === 0 ? (
                  <Text style={styles.emptyText}>{t('alarm.noRoster')}</Text>
                ) : (
                  <ScrollView style={styles.playerList} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 12 }}>
                    {teams.map(team => (
                      <View key={team.id}>
                        <View style={styles.teamHeader}>
                          <TeamBadge abbreviation={team.abbreviation ?? ''} size={20} />
                          <Text style={styles.teamHeaderName}>{team.abbreviation}</Text>
                        </View>

                        {team.players.map((player: any) => {
                          const isSelected = selectedPlayer?.id === player.id;
                          return (
                            <TouchableOpacity
                              key={player.id}
                              style={[styles.playerRow, isSelected && styles.playerRowSelected]}
                              onPress={() => setSelectedPlayer(isSelected ? null : player)}
                            >
                              <Text style={styles.playerJersey}>
                                {player.jersey ? `#${player.jersey}` : '  '}
                              </Text>
                              <Text style={[styles.playerName, isSelected && styles.playerNameSelected]}>
                                {player.name}
                              </Text>
                              {favoritePlayerIds.has(player.id) ? <Text style={styles.starBtnActive}>★</Text> : null}
                              <Text style={styles.playerPos}>{player.position}</Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    ))}
                  </ScrollView>
                )}

                {selectedPlayer && (
                  <>
                    <View style={styles.selectedPlayerHeader}>
                      <Text style={styles.selectedPlayerLabel}>
                        {selectedPlayer.name}
                      </Text>
                      {favoritePlayerIds.has(selectedPlayer.id) ? (
                        <Text style={styles.starBtnActive}>★</Text>
                      ) : null}
                    </View>

                    <Text style={styles.inputLabel}>{t('alarm.playerAlarm')}</Text>
                    <Text style={[styles.conditionHint, { marginTop: 4 }]}>{t('settings.playerCondSub')}</Text>

                    {/* ── Points Goal ── */}
                    <View style={styles.conditionCard}>
                      <View style={styles.conditionCardHeader}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.conditionCardTitle}>{t('alarm.ptsGoal')}</Text>
                          <Text style={styles.conditionCardSub}>{t('alarm.ptsGoalSub')}</Text>
                        </View>
                        <BasketballToggle
                          value={ptsGoalEnabled}
                          onValueChange={setPtsGoalEnabled}
                        />
                      </View>
                      {ptsGoalEnabled && (
                        <>
                          <View style={[styles.sliderRow, { marginTop: 10 }]}>
                            <Text style={styles.inputLabel}>{t('alarm.ptsThreshold')}</Text>
                            <Text style={styles.sliderValue}>{ptsGoalThreshold}</Text>
                          </View>
                          <Slider
                            style={styles.slider}
                            minimumValue={1} maximumValue={80} step={1}
                            value={ptsGoalThreshold}
                            onValueChange={setPtsGoalThreshold}
                            minimumTrackTintColor={C.orange}
                            maximumTrackTintColor={C.border}
                            thumbTintColor={C.orange}
                          />
                        </>
                      )}
                    </View>

                    {/* ── Early Points ── */}
                    <View style={styles.conditionCard}>
                      <View style={styles.conditionCardHeader}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.conditionCardTitle}>{t('alarm.earlyPts')}</Text>
                          <Text style={styles.conditionCardSub}>{t('alarm.earlyPtsSub')}</Text>
                        </View>
                        <BasketballToggle
                          value={ptsEarlyEnabled}
                          onValueChange={setPtsEarlyEnabled}
                        />
                      </View>
                      {ptsEarlyEnabled && (
                        <>
                          <View style={[styles.sliderRow, { marginTop: 10 }]}>
                            <Text style={styles.inputLabel}>{t('alarm.ptsThreshold')}</Text>
                            <Text style={styles.sliderValue}>{earlyPtsThreshold}</Text>
                          </View>
                          <Slider
                            style={styles.slider}
                            minimumValue={1} maximumValue={80} step={1}
                            value={earlyPtsThreshold}
                            onValueChange={setEarlyPtsThreshold}
                            minimumTrackTintColor={C.orange}
                            maximumTrackTintColor={C.border}
                            thumbTintColor={C.orange}
                          />
                          <Text style={[styles.inputLabel, { marginTop: 4 }]}>{t('alarm.byEndOfQ')}</Text>
                          <View style={styles.miniQuarterRow}>
                            {['1', '2', '3'].map(q => (
                              <TouchableOpacity
                                key={q}
                                style={[styles.miniQBtn, earlyQuarter === q && styles.quarterButtonActive]}
                                onPress={() => setEarlyQuarter(q)}
                              >
                                <Text style={[styles.quarterText, earlyQuarter === q && styles.quarterTextActive]}>
                                  Q{q}
                                </Text>
                              </TouchableOpacity>
                            ))}
                          </View>
                        </>
                      )}
                    </View>

                    {/* ── Triple-Double Watch ── */}
                    <View style={styles.conditionCard}>
                      <View style={styles.conditionCardHeader}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.conditionCardTitle}>{t('alarm.tripleDouble')}</Text>
                          <Text style={styles.conditionCardSub}>{t('alarm.tripleDoubleSub')}</Text>
                        </View>
                        <BasketballToggle
                          value={tdWatchEnabled}
                          onValueChange={setTdWatchEnabled}
                        />
                      </View>
                    </View>

                    <TouchableOpacity style={styles.startButton} onPress={startPlayerMonitoring}>
                      <Text style={styles.startButtonText}>{t('alarm.setAlarm')}</Text>
                    </TouchableOpacity>
                  </>
                )}
              </>
            )}

            {/* ── Boxscore tab ── */}
            {alarmTab === 'boxscore' && (() => {
              const state = selectedGame?.status?.type?.state;
              const isLive = state === 'in';
              const isFinal = state === 'post';
              const { away, home } = getTeams(selectedGame);

              if (rosterLoading) {
                return (
                  <View style={styles.rosterLoading}>
                    <ActivityIndicator color="#4d8cf5" />
                  </View>
                );
              }

              if (!boxscore) {
                return (
                  <View style={{ alignItems: 'center', paddingVertical: 24 }}>
                    <Text style={{ fontSize: 28, marginBottom: 8 }}>🏀</Text>
                    <Text style={styles.emptyText}>
                      {state === 'pre'
                        ? 'Stats will be available once the game tips off.'
                        : 'Boxscore unavailable.'}
                    </Text>
                  </View>
                );
              }

              const BS_COLS = ['MIN', 'PTS', 'REB', 'AST', 'STL'] as const;
              const minToNum = (m: string) => parseInt(m?.split(':')[0] ?? '0', 10);

              const renderTeamTable = (section: any, teamSide: 'away' | 'home') => {
                const teamInfo = teamSide === 'away' ? away : home;
                const teamName = teamInfo?.team?.abbreviation ?? (teamSide === 'away' ? 'AWAY' : 'HOME');
                const players: any[] = (section?.players ?? [])
                  .filter((p: any) => minToNum(p.stats?.MIN ?? '0') > 0)
                  .sort((a: any, b: any) => {
                    if (a.starter !== b.starter) return a.starter ? -1 : 1;
                    return minToNum(b.stats?.MIN ?? '0') - minToNum(a.stats?.MIN ?? '0');
                  });

                return (
                  <View key={teamSide} style={styles.bsTeamBlock}>
                    {/* Team header */}
                    <View style={styles.bsTeamHeader}>
                      <Text style={styles.bsTeamName}>{teamName}</Text>
                      {isLive && (
                        <View style={styles.bsLivePill}>
                          <Text style={styles.bsLiveText}>LIVE</Text>
                        </View>
                      )}
                    </View>

                    {/* Column headers */}
                    <View style={styles.bsRow}>
                      <Text style={[styles.bsPlayerCol, styles.bsHeaderText]}>PLAYER</Text>
                      {BS_COLS.map(col => (
                        <Text key={col} style={[styles.bsStatCol, styles.bsHeaderText]}>{col}</Text>
                      ))}
                    </View>

                    {/* Player rows */}
                    {players.map((p: any, i: number) => {
                      const nameParts = (p.name ?? '').split(' ');
                      const shortName = nameParts.length > 1
                        ? `${nameParts[0][0]}. ${nameParts.slice(1).join(' ')}`
                        : p.name;
                      return (
                        <View key={p.id ?? i} style={[styles.bsRow, i % 2 === 0 && styles.bsRowAlt]}>
                          <Text style={styles.bsPlayerCol} numberOfLines={1}>
                            {p.starter ? '● ' : '  '}{shortName}
                          </Text>
                          {BS_COLS.map(col => (
                            <Text key={col} style={styles.bsStatCol}>
                              {p.stats?.[col] ?? '—'}
                            </Text>
                          ))}
                        </View>
                      );
                    })}
                  </View>
                );
              };

              // Match sections to home/away by team_id
              const awaySection = boxscore.find((s: any) =>
                String(s.team_id) === String(away?.team?.id)
              ) ?? boxscore[0];
              const homeSection = boxscore.find((s: any) =>
                String(s.team_id) === String(home?.team?.id)
              ) ?? boxscore[1];

              return (
                <View>
                  {isFinal && (
                    <Text style={[styles.emptyText, { textAlign: 'center', marginBottom: 8, fontSize: 11 }]}>
                      Final Stats
                    </Text>
                  )}
                  {awaySection && renderTeamTable(awaySection, 'away')}
                  {homeSection && renderTeamTable(homeSection, 'home')}
                </View>
              );
            })()}

            {/* Cancel */}
            <TouchableOpacity style={styles.cancelButton} onPress={closeModal}>
              <Text style={styles.cancelButtonText}>{t('settings.cancel')}</Text>
            </TouchableOpacity>

          </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ── Info / Confirmation Modal ──────────────────────────────── */}
      <Modal visible={infoModal.visible} transparent animationType="fade" onRequestClose={hideInfo}>
        <View style={styles.infoOverlay}>
          <View style={styles.infoBox}>
            <Text style={styles.infoTitle}>{infoModal.title}</Text>
            <Text style={styles.infoMessage}>{infoModal.message}</Text>
            <TouchableOpacity style={styles.infoOkBtn} onPress={hideInfo}>
              <Text style={styles.infoOkText}>OK</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const makeStyles = (C: AppColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: C.bg },

  header: {
    fontSize: 24, fontWeight: '800', color: C.textPrimary,
    textAlign: 'center', paddingTop: 12, paddingBottom: 16, letterSpacing: 1.5,
  },

  sectionLabel: {
    fontSize: 11, fontWeight: '700', color: C.textMuted,
    letterSpacing: 1.5, marginBottom: 10,
  },

  dateStrip: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 8, paddingVertical: 6, marginBottom: 4,
  },
  dateArrow: { padding: 6 },
  dateLabel: {
    fontSize: 16, fontWeight: '800', color: C.textPrimary,
    textAlign: 'center', letterSpacing: 0.3,
  },
  dateSub: {
    fontSize: 11, color: C.accentBlue, textAlign: 'center',
    fontWeight: '600', marginTop: 1,
  },

  centeredMessage: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: C.textMuted, marginBottom: 6 },
  emptyText:  { fontSize: 13, color: C.textMuted, textAlign: 'center', paddingHorizontal: 32 },
  retryBtn:     { marginTop: 20, paddingHorizontal: 28, paddingVertical: 10, borderRadius: 10, backgroundColor: 'rgba(77,140,245,0.15)', borderWidth: 1, borderColor: C.accentBlue },
  retryBtnText: { color: C.accentBlue, fontWeight: '700', fontSize: 14 },

  gameCard: {
    backgroundColor: C.card, borderRadius: 16,
    marginHorizontal: 16, marginBottom: 12,
    padding: 16, borderWidth: 1, borderColor: C.border,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
  },
  cardHeader: {
    flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', marginBottom: 14,
  },
  liveBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: 'rgba(63,185,80,0.15)',
    borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3,
  },
  liveDot:  { width: 6, height: 6, borderRadius: 3, backgroundColor: C.liveGreen },
  liveText: { fontSize: 11, color: C.liveGreen, fontWeight: '800', letterSpacing: 1 },
  statusBadge: {
    backgroundColor: 'rgba(77,140,245,0.12)',
    borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3,
  },
  statusBadgeText: { fontSize: 11, color: C.accentBlue, fontWeight: '700', letterSpacing: 1 },
  statusDetail:    { fontSize: 12, color: C.textMuted },

  timesBlock: { alignItems: 'flex-end', flexShrink: 1 },
  localTime:  { fontSize: 15, fontWeight: '800', color: C.textPrimary },
  usTime:     { fontSize: 11, color: C.textMuted, marginTop: 1 },

  teamsRow:        { flexDirection: 'row', alignItems: 'center' },
  teamBlock:       { flex: 1, alignItems: 'center', gap: 6 },
  teamLogo:        { width: 56, height: 56 },
  logoPlaceholder: { backgroundColor: C.border, borderRadius: 28 },
  teamAbbr:        { fontSize: 14, fontWeight: '800', color: C.textPrimary, letterSpacing: 0.5 },
  scoreText:       { fontSize: 32, fontWeight: '800', color: C.textPrimary, lineHeight: 36 },
  vsDivider:       { width: 40, alignItems: 'center', gap: 6 },
  vsText:          { fontSize: 12, color: C.textMuted, fontWeight: '700', letterSpacing: 1 },
  watchScoreBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8, borderWidth: 1 },
  watchScoreText:  { fontSize: 11, fontWeight: '800' },

  starBtn:       { fontSize: 22, color: C.textMuted },
  starBtnActive: { color: '#f5c518' },

  // ── Broadcast row ─────────────────────────────────────────────────
  broadcastRow: {
    flexDirection: 'row', alignItems: 'center',
    marginTop: 10, gap: 6,
  },
  broadcastPill: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 7, paddingVertical: 3,
    backgroundColor: C.cardAlt, borderRadius: 20,
    gap: 4,
  },
  broadcastPillFree: {
    backgroundColor: 'rgba(63,185,80,0.07)',
  },
  broadcastChannelIcon: {
    width: 14, height: 14, borderRadius: 3,
  },
  broadcastChannelName: {
    fontSize: 10, fontWeight: '600', color: C.textMuted,
    maxWidth: 80,
  },
  broadcastBadgeFree: {
    fontSize: 7, fontWeight: '900', color: C.liveGreen,
    paddingHorizontal: 3, paddingVertical: 1,
    backgroundColor: 'rgba(63,185,80,0.15)',
    borderRadius: 3, overflow: 'hidden',
  },
  broadcastBadgePaid: {
    fontSize: 7, fontWeight: '900', color: C.gold,
    paddingHorizontal: 3, paddingVertical: 1,
    backgroundColor: 'rgba(240,165,0,0.15)',
    borderRadius: 3, overflow: 'hidden',
  },

  modalOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.75)' },
  modalContent: {
    backgroundColor: C.card,
    borderTopLeftRadius: 24, borderTopRightRadius: 24,
    borderWidth: 1, borderColor: C.border,
    padding: 24, paddingBottom: 40,
    maxHeight: '90%',
  },
  modalHeaderRow: {
    flexDirection: 'row', alignItems: 'flex-start',
    marginBottom: 16,
  },
  modalCloseBtn: {
    padding: 4, marginTop: 2,
  },
  modalSubtitle: { fontSize: 13, color: C.textMuted, marginBottom: 2 },
  modalGameName: { fontSize: 18, fontWeight: '800', color: C.textPrimary },

  alertTypeRow: { flexDirection: 'row', gap: 10, marginBottom: 16 },
  alertTypeBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingVertical: 9, borderRadius: 10,
    backgroundColor: C.bg, borderWidth: 1, borderColor: C.border,
  },
  alertTypeBtnActive: { borderColor: C.red, backgroundColor: 'rgba(201,8,42,0.12)' },
  alertTypeIcon: { fontSize: 14 },
  alertTypeText:       { fontSize: 12, fontWeight: '700', color: C.textMuted },
  alertTypeTextActive: { color: C.red },

  alarmTabs: {
    flexDirection: 'row', marginBottom: 20,
    backgroundColor: C.bg, borderRadius: 10, overflow: 'hidden',
    borderWidth: 1, borderColor: C.border,
  },
  alarmTab:           { flex: 1, paddingVertical: 9, alignItems: 'center' },
  alarmTabActive:     { backgroundColor: C.orange },
  alarmTabText:       { fontSize: 13, fontWeight: '700', color: C.textMuted },
  alarmTabTextActive: { color: '#fff' },

  inputLabel: { fontSize: 12, color: C.textMuted, fontWeight: '700', marginBottom: 0, letterSpacing: 1 },
  noCondRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    marginTop: 10, marginBottom: 4,
  },
  noCondSub: { fontSize: 11, color: C.textMuted, marginTop: 2, lineHeight: 15 },
  sliderRow: {
    flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', marginTop: 10,
  },
  sliderValue: { fontSize: 18, fontWeight: '800', color: C.orange },
  slider: { width: '100%', height: 40, marginBottom: 8 },

  quarterRow:          { flexDirection: 'row', gap: 10, marginBottom: 20 },
  quarterButton: {
    flex: 1, height: 46, borderRadius: 10,
    backgroundColor: C.bg, justifyContent: 'center', alignItems: 'center',
    borderWidth: 1, borderColor: C.border,
  },
  quarterButtonActive: { backgroundColor: C.orange, borderColor: C.orange },
  quarterText:         { fontSize: 14, fontWeight: '800', color: C.textMuted },
  quarterTextActive:   { color: '#fff' },

  startButton:      { backgroundColor: C.orange, padding: 16, borderRadius: 14, alignItems: 'center', marginTop: 4 },
  startButtonText:  { color: '#fff', fontWeight: '800', fontSize: 15 },
  cancelButton:     { padding: 14, alignItems: 'center', marginTop: 4 },
  cancelButtonText: { color: C.textMuted, fontSize: 15 },

  playerList: { maxHeight: 220, marginBottom: 12 },

  rosterLoading: {
    height: 80, justifyContent: 'center', alignItems: 'center',
    flexDirection: 'row', gap: 10,
  },
  rosterLoadingText: { color: C.textMuted, fontSize: 14 },

  teamHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingVertical: 6, paddingHorizontal: 2, marginTop: 6,
    borderBottomWidth: 1, borderColor: C.border,
  },
  teamHeaderLogo: { width: 20, height: 20 },
  teamHeaderName: { fontSize: 11, fontWeight: '800', color: C.accentBlue, letterSpacing: 1.5 },

  playerRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingVertical: 8, paddingHorizontal: 6,
    borderRadius: 8,
  },
  playerRowSelected: { backgroundColor: 'rgba(29,66,138,0.25)' },
  playerHeadshot:    { width: 32, height: 32, borderRadius: 16 },
  playerJersey:      { fontSize: 12, color: C.textMuted, width: 30, textAlign: 'right' },
  playerName:        { flex: 1, fontSize: 14, color: C.textPrimary, fontWeight: '600' },
  playerNameSelected:{ color: C.accentBlue },
  playerPos:         { fontSize: 12, color: C.textMuted, width: 28, textAlign: 'center' },

  selectedPlayerHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: 'rgba(29,66,138,0.15)',
    borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 12,
  },
  selectedPlayerLabel: { fontSize: 15, fontWeight: '800', color: C.textPrimary },
  playerStarBtn:       { padding: 4 },

  conditionHint: { fontSize: 12, color: C.textMuted, marginTop: -8, marginBottom: 12 },
  conditionCard: {
    backgroundColor: C.cardAlt, borderWidth: 1, borderColor: C.border,
    borderRadius: 10, padding: 12, marginBottom: 10,
  },
  conditionCardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  conditionCardTitle:  { fontSize: 14, fontWeight: '700', color: C.textPrimary },
  conditionCardSub:    { fontSize: 12, color: C.textMuted, marginTop: 2 },

  miniQuarterRow: { flexDirection: 'row', gap: 6, marginBottom: 8 },
  miniQBtn: {
    flex: 1, height: 38, borderRadius: 8,
    backgroundColor: C.bg, justifyContent: 'center', alignItems: 'center',
    borderWidth: 1, borderColor: C.border,
  },

  // ── Boxscore ──────────────────────────────────────────────────────
  bsTeamBlock:  { marginBottom: 16 },
  bsTeamHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingVertical: 6, marginBottom: 4,
    borderBottomWidth: 1, borderColor: C.border,
  },
  bsTeamName:   { fontSize: 13, fontWeight: '800', color: C.accentBlue, letterSpacing: 1.5, flex: 1 },
  bsLivePill:   { backgroundColor: 'rgba(63,185,80,0.15)', borderRadius: 5, paddingHorizontal: 6, paddingVertical: 2 },
  bsLiveText:   { fontSize: 9, fontWeight: '800', color: '#3fb950', letterSpacing: 1 },
  bsRow:        { flexDirection: 'row', alignItems: 'center', paddingVertical: 4, paddingHorizontal: 2 },
  bsRowAlt:     { backgroundColor: 'rgba(255,255,255,0.03)' },
  bsHeaderText: { color: C.textMuted, fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  bsPlayerCol:  { flex: 1, fontSize: 12, color: C.textPrimary, fontWeight: '500' },
  bsStatCol:    { width: 36, textAlign: 'center', fontSize: 12, color: C.textPrimary, fontWeight: '600' },

  // ── Info Modal ────────────────────────────────────────────────────
  infoOverlay: {
    flex: 1, backgroundColor: 'rgba(0,0,0,0.7)',
    alignItems: 'center', justifyContent: 'center', padding: 32,
  },
  infoBox: {
    width: '100%', backgroundColor: C.card,
    borderRadius: 20, borderWidth: 1, borderColor: C.border,
    padding: 28, alignItems: 'center',
  },
  infoTitle: {
    fontSize: 20, fontWeight: '900', color: C.textPrimary,
    letterSpacing: 0.5, marginBottom: 10,
  },
  infoMessage: {
    fontSize: 14, color: C.textMuted, textAlign: 'center',
    lineHeight: 20, marginBottom: 28,
  },
  infoOkBtn: {
    width: '100%', paddingVertical: 14, borderRadius: 12,
    backgroundColor: 'rgba(255,107,0,0.15)',
    borderWidth: 1, borderColor: 'rgba(255,107,0,0.4)',
    alignItems: 'center',
  },
  infoOkText: { color: C.orange, fontWeight: '800', fontSize: 15 },

  // ── League filter pills ───────────────────────────────────────────
  leaguePillsScroll: { height: 44, flexGrow: 0, flexShrink: 0, marginBottom: 2 },
  leaguePillsContainer: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 16, paddingVertical: 6, gap: 8,
  },
  leaguePill: {
    height: 32, paddingHorizontal: 14, borderRadius: 16,
    backgroundColor: C.cardAlt, borderWidth: 1, borderColor: C.border,
    flexShrink: 0, alignItems: 'center', justifyContent: 'center',
  },
  leaguePillActive: {
    backgroundColor: 'rgba(255,107,0,0.12)', borderColor: C.orange,
  },
  leaguePillText: {
    fontSize: 13, fontWeight: '700', color: C.textMuted,
    includeFontPadding: false, textAlignVertical: 'center', lineHeight: 16,
  },
  leaguePillTextActive: { color: C.orange },

});
