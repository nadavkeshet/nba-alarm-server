import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import messaging from '@react-native-firebase/messaging';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ALL_TEAMS_CACHE_KEY, SPORTS_CACHE_KEY } from '../../constants/storage-keys';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from '../../context/ThemeContext';
import { useLanguage } from '../../context/LanguageContext';
import { friendlyError } from '../../utils/errors';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  ScrollView,
  SectionList,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Slider from '@react-native-community/slider';
import { BasketballToggle } from '../../components/basketball-toggle';
import { apiDelete, apiGet, apiPostJson } from '../../services/api';
import { teamFullToHe } from '../../utils/teamNames';
import { signal } from '../../utils/telemetry';
import {
  type SearchPlayer,
  type SearchTeam,
  type SquadPlayer,
  deleteFavCompetition,
  deleteFavPlayer as deleteSoccerFavPlayer,
  deleteFavTeam as deleteSoccerFavTeam,
  getFavorites,
  getStandings,
  getTeamSquad,
  searchAll,
  upsertFavCompetition,
  upsertFavPlayer,
  upsertFavTeam,
  upsertSoccerHistoric,
} from '../../services/soccer-service';
import { followTeam, unfollowTeam } from '../../services/follow-service';
import {
  SOCCER_HISTORIC_GROUPS,
  type SoccerFavPlayer,
  type SoccerFavTeam,
  type SoccerFavoritesResponse,
  type SoccerFollowConfig,
  type SoccerHistoricCategoryKey,
  type SoccerHistoricPref,
} from '../../types/soccer';
import { defaultFollowConfig, parseServerConfig } from '../../utils/followConfig';
import { LeagueCatalog } from '../../services/league-catalog';
import { WC2026_SEARCH_TEAMS, WC2026_TEAMS, type WcTeam } from '../../data/wc2026-teams';
import { HamburgerButton } from '../../components/drawer-menu';
import type {
  AppSettings,
  CachedPlayer,
  CachedTeam,
  FavTab,
  FavTeam,
  GlobalRadar,
  HistoricalCats,
  IoniconName,
} from '../../components/favorites/types';
import { BballTeamLogo, FavPillButton, LeagueBadge, QRow, SliderField, SoccerTeamLogo } from '../../components/favorites/parts';
import { SoccerCriteriaEditor } from '../../components/favorites/SoccerCriteriaEditor';
import { makeStyles } from '../../components/favorites/styles';
import { SkeletonAlarmCard } from '../../components/skeleton-card';
import { qFromLabel, qName } from '../../utils/quarters';
import { ConfirmDialog, type ConfirmRequest } from '../../components/confirm-dialog';

const SETTINGS_CACHE_KEY = 'fav_settings_cache_v1';

// ─── FavoritesScreen ──────────────────────────────────────────────────────────

export default function FavoritesScreen() {
  const { colors: C } = useTheme();
  const { t, isHebrew } = useLanguage();
  const styles = useMemo(() => makeStyles(C, isHebrew), [C, isHebrew]);
  const insets = useSafeAreaInsets();
  const [userToken, setUserToken]       = useState('');
  const [tokenLoaded, setTokenLoaded]   = useState(false);
  const [settings, setSettings]         = useState<AppSettings | null>(null);
  const [soccerFavs, setSoccerFavs]     = useState<SoccerFavoritesResponse | null>(null);
  const [soccerHistoric, setSoccerHistoric] = useState<SoccerHistoricPref | null>(null);
  const [loading, setLoading]           = useState(false);
  const [radarRunning, setRadarRunning] = useState(false);
  const [saving, setSaving]             = useState(false);
  const [savedId, setSavedId]           = useState<string | null>(null);
  const [activeTab, setActiveTab]       = useState<FavTab>('basketball');
  const [leaguePickerVisible, setLeaguePickerVisible] = useState(false);
  const [compEdits, setCompEdits] = useState<Record<string, { drama_threshold: number; alert_type: 'alarm' | 'silent' }>>({});
  const [soccerTeamEdits, setSoccerTeamEdits] = useState<Record<string, {
    config: SoccerFollowConfig; alert_type: 'alarm' | 'silent'; paused: boolean; notify_at_kickoff: boolean;
  }>>({});
  // One dialog for notices, for failures (a remove or a pause used to fail
  // silently) and for the confirm before removing a favorite.
  const [dialog, setDialog] = useState<ConfirmRequest | null>(null);
  const showInfo = (title: string, message: string) => setDialog({ title, message });
  const showFailure = (e: unknown) => setDialog({ title: t('ux.err.notSaved'), message: friendlyError(e, t) });
  const confirmRemove = (name: string, onConfirm: () => void) => setDialog({
    title: t('ux.confirm.removeFavTitle'),
    message: t('ux.confirm.removeFav', name),
    confirmLabel: t('settings.remove'),
    onConfirm,
  });

  const [allTeams, setAllTeams] = useState<CachedTeam[]>([]);
  const [bbLogoMap, setBbLogoMap] = useState<Record<string, string>>({});
  const [teamCrestMap, setTeamCrestMap] = useState<Map<string, string>>(new Map());
  const [soccerTeamCache, setSoccerTeamCache] = useState<SearchTeam[]>([]);

  // Soccer team add modal
  const [soccerTeamModalVisible, setSoccerTeamModalVisible] = useState(false);
  const [pickedSoccerTeam, setPickedSoccerTeam]             = useState<SearchTeam | null>(null);
  const [soccerTeamSearch, setSoccerTeamSearch]             = useState('');
  const [soccerTeamResults, setSoccerTeamResults]           = useState<SearchTeam[]>([]);
  const [soccerTeamSearching, setSoccerTeamSearching]       = useState(false);
  const [newSoccerConfig, setNewSoccerConfig]         = useState<SoccerFollowConfig>(defaultFollowConfig);
  const [newSoccerAlertType, setNewSoccerAlertType]   = useState<'alarm' | 'silent'>('silent');
  const [newSoccerNotifyKickoff, setNewSoccerNotifyKickoff] = useState(false);

  // Soccer player add modal
  const [soccerPlayerModalVisible, setSoccerPlayerModalVisible] = useState(false);
  const [pickedWcTeam, setPickedWcTeam]                         = useState<WcTeam | null>(null);
  const [wcSquadPlayers, setWcSquadPlayers]                     = useState<SquadPlayer[]>([]);
  const [wcSquadLoading, setWcSquadLoading]                     = useState(false);
  const [pickedSoccerPlayer, setPickedSoccerPlayer]             = useState<SearchPlayer | null>(null);
  const [soccerPlayerSearch, setSoccerPlayerSearch]             = useState('');
  const [newSoccerPlayerAlertType, setNewSoccerPlayerAlertType] = useState<'alarm' | 'silent'>('silent');

  const [leagueBrowseTeams, setLeagueBrowseTeams]   = useState<SearchTeam[]>([]);
  const [leagueBrowseLoading, setLeagueBrowseLoading] = useState(false);

  const soccerTeamDebounceRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soccerPlayerDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [soccerPickerLeague, setSoccerPickerLeague] = useState<string>('premier_league');

  const ListSeparator = useCallback(() => <View style={styles.separator} />, []);

  // Global radar local inputs
  const [radarMaxDiff, setRadarMaxDiff]     = useState('5');
  const [radarStartQ, setRadarStartQ]       = useState('4');
  const [radarLeagues, setRadarLeagues]     = useState<string[]>(['nba']);

  // Per-team in-place edit state
  const [teamEdits, setTeamEdits] = useState<Record<string, { max_diff: number; start_quarter: string; alert_type: string; broadcast_only: boolean; notify_at_start: boolean }>>({});

  // ── League filter + search (shared between team & player pickers) ────
  const LEAGUES = [
    { id: 'nba',          label: 'NBA' },
    { id: 'euroleague',   label: 'Euroleague' },
    { id: 'eurocup',      label: 'EuroCup' },
    { id: 'bcl',          label: 'BCL' },
    { id: 'winner_league', label: 'Winner' },
  ] as const;

  const [pickerLeague, setPickerLeague] = useState<string>('nba');
  const [pickerSearch, setPickerSearch] = useState('');

  // ── Add Team Modal state ──────────────────────────────────────────────
  const [teamModalVisible, setTeamModalVisible] = useState(false);
  const [pickedTeam, setPickedTeam]             = useState<CachedTeam | null>(null);
  const [newTeamMaxDiff, setNewTeamMaxDiff]           = useState(5);
  const [newTeamStartQ, setNewTeamStartQ]             = useState('4');
  const [newTeamAlertType, setNewTeamAlertType]       = useState<'alarm' | 'silent'>('silent');
  const [newTeamBroadcastOnly, setNewTeamBroadcastOnly] = useState(false);
  const [newTeamNoCondition, setNewTeamNoCondition]   = useState(false);

  // Per-player in-place edit state
  const [playerEdits, setPlayerEdits] = useState<Record<string, {
    totalPtsEnabled: boolean; total_pts: number;
    hotStartEnabled: boolean; early_pts_q: string; early_pts: number;
    td_watch: boolean; alert_type: string; broadcast_only: boolean;
  }>>({});

  // ── Add Player Modal state ────────────────────────────────────────────
  const [playerModalVisible, setPlayerModalVisible]   = useState(false);
  const [pickedTeamForPlayer, setPickedTeamForPlayer] = useState<CachedTeam | null>(null);
  const [pickedPlayer, setPickedPlayer]               = useState<CachedPlayer | null>(null);
  const [newTotalPtsEnabled,  setNewTotalPtsEnabled]  = useState(false);
  const [newTotalPts,         setNewTotalPts]         = useState(40);
  const [newHotStartEnabled,  setNewHotStartEnabled]  = useState(false);
  const [newHotStartQ,        setNewHotStartQ]        = useState('1');
  const [newHotStartPts,      setNewHotStartPts]      = useState(15);
  const [newTdWatch,          setNewTdWatch]          = useState(false);
  const [newPlayerAlertType,     setNewPlayerAlertType]     = useState<'alarm' | 'silent'>('silent');
  const [newPlayerBroadcastOnly, setNewPlayerBroadcastOnly] = useState(false);

  // ── Load push token once ───────────────────────────────────────────────
  useEffect(() => {
    messaging().getToken()
      .then(tok => setUserToken(tok))
      .catch(() => {})
      .finally(() => setTokenLoaded(true));
  }, []);

  // ── Load basketball teams (with AsyncStorage cache for instant open) ──
  useEffect(() => {
    AsyncStorage.getItem(ALL_TEAMS_CACHE_KEY)
      .then(raw => { if (raw) setAllTeams(JSON.parse(raw)); })
      .catch(() => {});
    apiGet('/all-teams-and-players')
      .then(r => r.json())
      .then(resp => {
        const teams = resp.teams ?? [];
        setAllTeams(teams);
        AsyncStorage.setItem(ALL_TEAMS_CACHE_KEY, JSON.stringify(teams)).catch(() => {});
      })
      .catch(() => {});
  }, []);

  // ── Build soccer team cache + crest map + bb logo map from sports cache ─
  useEffect(() => {
    AsyncStorage.getItem(SPORTS_CACHE_KEY).then(raw => {
      if (!raw) return;
      try {
        const cache = JSON.parse(raw);
        const crestMap = new Map<string, string>();
        const teamMap  = new Map<string, SearchTeam>();
        const bbLogos: Record<string, string> = {};
        for (const day of cache.dateGroups ?? []) {
          for (const lg of day.leagueGroups ?? []) {
            for (const m of lg.soccer ?? []) {
              if (m.home?.id) {
                if (m.home.crest) crestMap.set(m.home.id, m.home.crest);
                if (!teamMap.has(m.home.id))
                  teamMap.set(m.home.id, { id: m.home.id, name: m.home.name ?? '', logo: m.home.crest, sport: 'football', league: lg.leagueId });
              }
              if (m.away?.id) {
                if (m.away.crest) crestMap.set(m.away.id, m.away.crest);
                if (!teamMap.has(m.away.id))
                  teamMap.set(m.away.id, { id: m.away.id, name: m.away.name ?? '', logo: m.away.crest, sport: 'football', league: lg.leagueId });
              }
            }
            // Extract basketball team logos from ESPN game data
            for (const g of lg.basketball ?? []) {
              if (g.homeTeam && g.homeLogo) bbLogos[g.homeTeam] = g.homeLogo;
              if (g.awayTeam && g.awayLogo) bbLogos[g.awayTeam] = g.awayLogo;
            }
          }
        }
        if (crestMap.size > 0) setTeamCrestMap(crestMap);
        if (teamMap.size > 0)  setSoccerTeamCache(Array.from(teamMap.values()));
        if (Object.keys(bbLogos).length > 0) setBbLogoMap(bbLogos);
      } catch {}
    }).catch(() => {});
  }, []);

  // ── Auto-fetch teams from standings when cache is empty for the selected league ─
  useEffect(() => {
    if (!soccerTeamModalVisible || pickedSoccerTeam) return;
    if (soccerTeamSearch.length >= 2) return;
    // World Cup: always use bundled static list (sports cache only has partial teams)
    if (soccerPickerLeague === 'world_cup') {
      setLeagueBrowseTeams(WC2026_SEARCH_TEAMS);
      setTeamCrestMap(prev => {
        const next = new Map(prev);
        for (const t of WC2026_SEARCH_TEAMS) if (t.logo) next.set(t.id, t.logo);
        return next;
      });
      return;
    }
    const cached = soccerTeamCache.filter(tm => tm.league === soccerPickerLeague);
    if (cached.length > 0) { setLeagueBrowseTeams([]); return; }
    setLeagueBrowseLoading(true);
    setLeagueBrowseTeams([]);
    getStandings(soccerPickerLeague)
      .then(standings => {
        const teams: SearchTeam[] = (standings.standings ?? []).map(row => ({
          id: String(row.team_id),
          name: row.team_name,
          logo: row.team_crest,
          sport: 'football' as const,
          league: soccerPickerLeague,
        }));
        setTeamCrestMap(prev => {
          const next = new Map(prev);
          for (const row of standings.standings ?? []) {
            if (row.team_crest) next.set(String(row.team_id), row.team_crest);
          }
          return next;
        });
        setLeagueBrowseTeams(teams);
      })
      .catch(() => {})
      .finally(() => setLeagueBrowseLoading(false));
  }, [soccerTeamModalVisible, soccerPickerLeague, soccerTeamCache, pickedSoccerTeam, soccerTeamSearch]);

  // ── Debounced soccer team / player search ────────────────────────────
  useEffect(() => {
    if (soccerTeamDebounceRef.current) clearTimeout(soccerTeamDebounceRef.current);
    if (soccerTeamSearch.length < 2) { setSoccerTeamResults([]); setSoccerTeamSearching(false); return; }
    setSoccerTeamSearching(true);
    soccerTeamDebounceRef.current = setTimeout(async () => {
      try {
        const results = await searchAll(soccerTeamSearch);
        setSoccerTeamResults(results.teams.filter(t => t.sport === 'football'));
      } catch {}
      setSoccerTeamSearching(false);
    }, 300);
  }, [soccerTeamSearch]);

  // Load squad when a WC team is picked in the player modal
  useEffect(() => {
    if (!pickedWcTeam || !soccerPlayerModalVisible) return;
    let cancelled = false;
    setWcSquadLoading(true);
    setWcSquadPlayers([]);
    getTeamSquad(pickedWcTeam.id)
      .then(players => {
        if (cancelled) return;
        const order: Record<string, number> = { GK: 0, DF: 1, MF: 2, FW: 3 };
        setWcSquadPlayers([...players].sort((a, b) =>
          (order[a.position ?? ''] ?? 9) - (order[b.position ?? ''] ?? 9)
        ));
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setWcSquadLoading(false); });
    return () => { cancelled = true; };
  }, [pickedWcTeam, soccerPlayerModalVisible]);

  // ── Load settings + radar on focus ───────────────────────────────────
  const settingsLoaded = useRef(false);

  const applySettingsData = useCallback((s: AppSettings, radarIsRunning: boolean) => {
    setSettings(s);
    if (s.soccer_historic) setSoccerHistoric(s.soccer_historic);
    setRadarRunning(radarIsRunning);
    setRadarMaxDiff(String(s.GlobalGameRadar?.max_diff ?? 5));
    setRadarStartQ(String(s.GlobalGameRadar?.start_quarter ?? 4));
    setRadarLeagues(s.GlobalGameRadar?.leagues?.length ? s.GlobalGameRadar.leagues : ['nba']);
    const edits: Record<string, { max_diff: number; start_quarter: string; alert_type: string; broadcast_only: boolean; notify_at_start: boolean }> = {};
    for (const ft of s.FavoriteTeams ?? []) {
      edits[ft.team_id] = { max_diff: ft.max_diff, start_quarter: String(ft.start_quarter), alert_type: ft.alert_type ?? 'silent', broadcast_only: ft.broadcast_only ?? false, notify_at_start: ft.notify_at_start ?? false };
    }
    setTeamEdits(edits);
    const pEdits: Record<string, { totalPtsEnabled: boolean; total_pts: number; hotStartEnabled: boolean; early_pts_q: string; early_pts: number; td_watch: boolean; alert_type: string; broadcast_only: boolean }> = {};
    for (const [pid, p] of Object.entries(s.FavoritePlayers ?? {})) {
      pEdits[pid] = { totalPtsEnabled: p.total_pts != null, total_pts: p.total_pts ?? 40, hotStartEnabled: p.early_pts != null && p.early_pts_q != null, early_pts_q: String(p.early_pts_q ?? 1), early_pts: p.early_pts ?? 15, td_watch: p.td_watch ?? false, alert_type: p.alert_type ?? 'silent', broadcast_only: p.broadcast_only ?? false };
    }
    setPlayerEdits(pEdits);
  }, []);

  const loadSettings = useCallback(async () => {
    // Stale-while-revalidate: show cached data instantly, then refresh from network
    if (!settingsLoaded.current) {
      try {
        const raw = await AsyncStorage.getItem(SETTINGS_CACHE_KEY);
        if (raw) {
          const { settings: cs, radarRunning: cr } = JSON.parse(raw);
          applySettingsData(cs, cr ?? false);
        }
      } catch {}
    }
    try {
      const tokenParam = userToken ? `?user_token=${encodeURIComponent(userToken)}` : '';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8_000);
      const [sRes, rRes] = await Promise.all([
        apiGet(`/settings${tokenParam}`, { signal: ctrl.signal }),
        apiGet('/radar-status', { signal: ctrl.signal }),
      ]);
      clearTimeout(timer);
      const s: AppSettings = await sRes.json();
      const r              = await rRes.json();
      applySettingsData(s, r.running ?? false);
      AsyncStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify({ settings: s, radarRunning: r.running ?? false })).catch(() => {});

      // Load soccer favorites (non-blocking)
      if (userToken) {
        getFavorites(userToken).then(favs => {
          setSoccerFavs(favs);
          const sEdits: Record<string, { config: SoccerFollowConfig; alert_type: 'alarm' | 'silent'; paused: boolean; notify_at_kickoff: boolean }> = {};
          for (const tm of favs.teams) {
            sEdits[tm.team_id] = { config: parseServerConfig(tm), alert_type: tm.alert_type, paused: tm.paused, notify_at_kickoff: tm.notify_at_kickoff ?? false };
            // Sync each server-side soccer fav team to the local follow store so the
            // feed tab can filter matches for this team without a separate API call.
            followTeam({
              id: tm.team_id,
              name: tm.team_name || tm.team_id,
              sport: 'football',
              altIds: tm.team_ids ?? [],
            }).catch(() => {});
          }
          setSoccerTeamEdits(sEdits);
          const cEdits: Record<string, { drama_threshold: number; alert_type: 'alarm' | 'silent' }> = {};
          for (const c of favs.competitions) {
            cEdits[c.competition_id] = { drama_threshold: c.drama_threshold, alert_type: c.alert_type ?? 'silent' };
          }
          setCompEdits(cEdits);
        }).catch(() => {});
      }
    } catch (e) {
      console.error('Favorites load error:', e);
    } finally {
      settingsLoaded.current = true;
      setLoading(false);
    }
  }, [userToken, applySettingsData]);

  useEffect(() => { if (tokenLoaded) loadSettings(); }, [loadSettings, tokenLoaded]);

  const flashSaved = useCallback((id: string) => {
    setSavedId(id);
    setTimeout(() => setSavedId(prev => prev === id ? null : prev), 1500);
  }, []);

  const requireToken = (): boolean => {
    if (userToken) return true;
    showInfo(t('settings.notReady'), t('settings.notReadyMsg'));
    return false;
  };

  // ── API helpers ────────────────────────────────────────────────────────
  const patchGlobalRadar = async (patch: Partial<GlobalRadar>) => {
    if (!requireToken() || !settings) return;
    const next = { ...settings.GlobalGameRadar, ...patch };
    setSettings(s => s ? { ...s, GlobalGameRadar: next } : s);
    setSaving(true);
    try {
      await apiPostJson('/settings/global-radar', { ...next, user_token: userToken });
      if (next.enabled && !radarRunning) {
        await apiPostJson('/start-radar', { push_token: '', sound_channel: 'classic_alarm' });
        setRadarRunning(true);
      }
      Haptics.selectionAsync();
      flashSaved('radar');
    } finally { setSaving(false); }
  };

  const patchHistorical = async (patch: { enabled?: boolean; alert_type?: string; categories?: Partial<HistoricalCats> }) => {
    if (!requireToken() || !settings) return;
    const cur  = settings.HistoricalMode;
    const next = { enabled: patch.enabled ?? cur.enabled, alert_type: patch.alert_type ?? cur.alert_type ?? 'silent', categories: { ...cur.categories, ...patch.categories } };
    setSettings(s => s ? { ...s, HistoricalMode: next } : s);
    setSaving(true);
    try {
      await apiPostJson('/settings/historical', { ...next, user_token: userToken });
      Haptics.selectionAsync();
    } finally { setSaving(false); }
  };

  const patchSoccerHistoric = async (patch: { enabled?: boolean; alert_type?: 'alarm' | 'silent'; categories?: Partial<Record<SoccerHistoricCategoryKey, boolean>> }) => {
    if (!requireToken()) return;
    const defaults: SoccerHistoricPref = { enabled: false, alert_type: 'silent', categories: {} as Record<SoccerHistoricCategoryKey, boolean> };
    const cur  = soccerHistoric ?? defaults;
    const next: SoccerHistoricPref = {
      enabled:    patch.enabled    ?? cur.enabled,
      alert_type: patch.alert_type ?? cur.alert_type,
      categories: { ...cur.categories, ...patch.categories },
    };
    setSoccerHistoric(next);
    setSaving(true);
    try {
      await upsertSoccerHistoric({ userToken, enabled: next.enabled, alertType: next.alert_type, categories: next.categories });
      Haptics.selectionAsync();
    } finally { setSaving(false); }
  };

  // ── Team CRUD ─────────────────────────────────────────────────────────
  /** Saves a favorite team; true when the server took it. */
  const saveTeam = async (payload: FavTeam): Promise<boolean> => {
    if (!requireToken()) return false;
    setSaving(true);
    try {
      const resp = await apiPostJson('/settings/teams', { ...payload, user_token: userToken });
      if (!resp.ok) {
        const msg = await resp.text().catch(() => '');
        showInfo(t('ux.err.title'), friendlyError(`HTTP ${resp.status} ${msg}`, t));
        setSaving(false);
        return false;
      }
      setSettings(s => s ? {
        ...s,
        FavoriteTeams: [...s.FavoriteTeams.filter(ft => ft.team_id !== payload.team_id), payload],
      } : s);
      setTeamEdits(prev => ({
        ...prev,
        [payload.team_id]: { max_diff: payload.max_diff, start_quarter: String(payload.start_quarter), alert_type: payload.alert_type, broadcast_only: payload.broadcast_only ?? false, notify_at_start: payload.notify_at_start ?? false },
      }));
      return true;
    } catch (e: unknown) {
      showInfo(t('ux.err.title'), friendlyError(e, t));
      return false;
    } finally { setSaving(false); }
  };

  const removeTeam = (team_id: string, name: string) => {
    if (!requireToken()) return;
    confirmRemove(name, async () => {
      const q = `?user_token=${encodeURIComponent(userToken)}`;
      try {
        const resp = await apiDelete(`/settings/teams/${team_id}${q}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      } catch (e) {
        showFailure(e);
        return;
      }
      signal('Favorite.Team.Removed');
      setSettings(s => s ? { ...s, FavoriteTeams: s.FavoriteTeams.filter(ft => ft.team_id !== team_id) } : s);
      setTeamEdits(prev => { const n = { ...prev }; delete n[team_id]; return n; });
    });
  };

  const togglePauseTeam = async (team_id: string, currentPaused: boolean) => {
    if (!requireToken()) return;
    const next = !currentPaused;
    const applyPaused = (paused: boolean) => setSettings(s => s ? {
      ...s,
      FavoriteTeams: s.FavoriteTeams.map(ft => ft.team_id === team_id ? { ...ft, paused } : ft),
    } : s);
    // Flip it on screen at once, and flip it back if the server says no.
    applyPaused(next);
    try {
      const resp = await apiPostJson(`/settings/teams/${team_id}/pause`, { user_token: userToken, paused: next });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      signal('Favorites.Paused', { value: String(next) });
    } catch (e) {
      applyPaused(currentPaused);
      showFailure(e);
    }
  };

  const pauseAllFavorites = async (paused: boolean) => {
    if (!requireToken()) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    try {
      const resp = await apiPostJson('/settings/favorites/pause-all', { user_token: userToken, paused });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    } catch (e) {
      showFailure(e);
      return;
    }
    setSettings(s => s ? {
      ...s,
      FavoriteTeams:   s.FavoriteTeams.map(ft => ({ ...ft, paused })),
      FavoritePlayers: Object.fromEntries(Object.entries(s.FavoritePlayers).map(([id, p]) => [id, { ...p, paused }])),
    } : s);
  };

  const togglePausePlayer = async (player_id: string, currentPaused: boolean) => {
    if (!requireToken()) return;
    const next = !currentPaused;
    const applyPaused = (paused: boolean) => setSettings(s => s ? {
      ...s,
      FavoritePlayers: {
        ...s.FavoritePlayers,
        [player_id]: { ...s.FavoritePlayers[player_id], paused },
      },
    } : s);
    applyPaused(next);
    try {
      const resp = await apiPostJson(`/settings/players/${player_id}/pause`, { user_token: userToken, paused: next });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      signal('Favorites.Paused', { value: String(next) });
    } catch (e) {
      applyPaused(currentPaused);
      showFailure(e);
    }
  };

  const confirmAddTeam = async () => {
    if (!pickedTeam) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    await saveTeam({
      team_id:         pickedTeam.id,
      team_name:       pickedTeam.name,
      league:          pickedTeam.league ?? 'nba',
      max_diff:        newTeamMaxDiff || 5,
      notify_at_start: newTeamNoCondition,
      start_quarter:   parseInt(newTeamStartQ, 10) || 4,
      alert_type:      newTeamAlertType,
      broadcast_only:  newTeamBroadcastOnly,
    });
    signal('Favorite.Team.Added', { mode: newTeamAlertType, maxDiff: String(newTeamMaxDiff || 5) });
    closeTeamModal();
  };

  const updateExistingTeam = async (team: FavTeam) => {
    const edit = teamEdits[team.team_id] ?? { max_diff: team.max_diff, start_quarter: String(team.start_quarter), alert_type: team.alert_type, broadcast_only: team.broadcast_only ?? false, notify_at_start: team.notify_at_start ?? false };
    const ok = await saveTeam({
      ...team,
      max_diff:        edit.max_diff || 5,
      start_quarter:   parseInt(edit.start_quarter, 10) || 4,
      alert_type:      edit.alert_type,
      broadcast_only:  edit.broadcast_only,
      notify_at_start: edit.notify_at_start,
    });
    if (!ok) return;
    // The buzz and "Saved" only once the server took it (they came first).
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    flashSaved(team.team_id);
  };

  // ── Player CRUD ───────────────────────────────────────────────────────
  const confirmAddPlayer = async () => {
    if (!requireToken() || !pickedPlayer) return;
    if (!newTotalPtsEnabled && !newHotStartEnabled && !newTdWatch) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      showInfo(t('alarm.noCondition'), t('alarm.noConditionMsg'));
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const payload = {
      user_token:     userToken,
      player_id:      pickedPlayer.id,
      name:           pickedPlayer.name,
      league:         pickedTeamForPlayer?.league ?? 'nba',
      total_pts:      newTotalPtsEnabled  ? (newTotalPts  || 40) : null,
      early_pts_q:    newHotStartEnabled  ? (parseInt(newHotStartQ, 10) || 1) : null,
      early_pts:      newHotStartEnabled  ? (newHotStartPts || 15) : null,
      td_watch:       newTdWatch,
      alert_type:     newPlayerAlertType,
      broadcast_only: newPlayerBroadcastOnly,
    };
    setSaving(true);
    try {
      const resp = await apiPostJson('/settings/players', payload);
      if (!resp.ok) {
        const msg = await resp.text().catch(() => '');
        showInfo(t('ux.err.title'), friendlyError(`HTTP ${resp.status} ${msg}`, t));
        setSaving(false);
        return;
      }
      // Verify the write actually landed — server always returns 200 even on DB failure
      const verifyResp = await apiGet(`/settings?user_token=${encodeURIComponent(userToken)}`);
      if (verifyResp.ok) {
        const verified = await verifyResp.json();
        if (!verified.FavoritePlayers?.[pickedPlayer.id]) {
          showInfo(t('ux.err.title'), t('ux.err.generic'));
          setSaving(false);
          return;
        }
      }
      setSettings(s => s ? {
        ...s,
        FavoritePlayers: {
          ...s.FavoritePlayers,
          [pickedPlayer.id]: {
            name:           pickedPlayer.name,
            total_pts:      payload.total_pts,
            early_pts_q:    payload.early_pts_q,
            early_pts:      payload.early_pts,
            td_watch:       payload.td_watch,
            alert_type:     newPlayerAlertType,
            broadcast_only: newPlayerBroadcastOnly,
          },
        },
      } : s);
      setPlayerEdits(prev => ({
        ...prev,
        [pickedPlayer.id]: {
          totalPtsEnabled: payload.total_pts    != null,
          total_pts:       payload.total_pts    ?? 40,
          hotStartEnabled: payload.early_pts != null,
          early_pts_q:     String(payload.early_pts_q  ?? 1),
          early_pts:       payload.early_pts ?? 15,
          td_watch:        payload.td_watch,
          alert_type:      newPlayerAlertType,
          broadcast_only:  newPlayerBroadcastOnly,
        },
      }));
      signal('Favorite.Player.Added', { mode: newPlayerAlertType, totalPts: String(payload.total_pts ?? 0), earlyPts: String(payload.early_pts ?? 0), tripleDbl: String(payload.td_watch) });
      closePlayerModal();
    } catch (e: unknown) {
      showInfo(t('ux.err.title'), friendlyError(e, t));
    } finally { setSaving(false); }
  };

  const savePlayerSettings = async (player_id: string, name: string, alert_type: string) => {
    if (!requireToken()) return;
    const edit = playerEdits[player_id];
    if (!edit) return;
    const payload = {
      user_token:     userToken,
      player_id,
      name,
      league:         settings?.FavoritePlayers?.[player_id]?.league ?? 'nba',
      total_pts:      edit.totalPtsEnabled  ? (edit.total_pts || 40) : null,
      early_pts_q:    edit.hotStartEnabled  ? (parseInt(edit.early_pts_q, 10) || 1) : null,
      early_pts:      edit.hotStartEnabled  ? (edit.early_pts || 15) : null,
      td_watch:       edit.td_watch,
      alert_type,
      broadcast_only: edit.broadcast_only ?? false,
    };
    setSaving(true);
    try {
      const resp = await apiPostJson('/settings/players', payload);
      if (!resp.ok) {
        showInfo(t('ux.err.title'), friendlyError(`HTTP ${resp.status}`, t));
        return;
      }
      setSettings(s => s ? {
        ...s,
        FavoritePlayers: {
          ...s.FavoritePlayers,
          [player_id]: {
            name,
            total_pts:     payload.total_pts,
            early_pts_q:   payload.early_pts_q,
            early_pts:     payload.early_pts,
            td_watch:      payload.td_watch,
            alert_type,
            broadcast_only: payload.broadcast_only,
          },
        },
      } : s);
      // Saved: the card now shows the server's values, with nothing pending.
      setPlayerEdits(prev => { const n = { ...prev }; delete n[player_id]; return n; });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      flashSaved(player_id);
    } catch (e: unknown) {
      showInfo(t('ux.err.title'), friendlyError(e, t));
    } finally { setSaving(false); }
  };

  const removePlayer = (player_id: string, name: string) => {
    if (!requireToken()) return;
    confirmRemove(name, async () => {
      const q = `?user_token=${encodeURIComponent(userToken)}`;
      try {
        const resp = await apiDelete(`/settings/players/${player_id}${q}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      } catch (e) {
        showFailure(e);
        return;
      }
      setSettings(s => {
        if (!s) return s;
        const next = { ...s.FavoritePlayers };
        delete next[player_id];
        const updated = { ...s, FavoritePlayers: next };
        // Keep AsyncStorage cache in sync so cold-start doesn't show deleted player
        AsyncStorage.getItem(SETTINGS_CACHE_KEY).then(raw => {
          if (!raw) return;
          try {
            const cached = JSON.parse(raw);
            if (cached?.settings?.FavoritePlayers) {
              delete cached.settings.FavoritePlayers[player_id];
              AsyncStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(cached)).catch(() => {});
            }
          } catch {}
        }).catch(() => {});
        return updated;
      });
      setPlayerEdits(prev => { const n = { ...prev }; delete n[player_id]; return n; });
      signal('Favorite.Player.Removed');
    });
  };

  // ── Soccer team CRUD ──────────────────────────────────────────
  const saveSoccerTeam = async (teamId: string) => {
    if (!requireToken()) return;
    const team = soccerFavs?.teams.find(t => t.team_id === teamId);
    if (!team) return;
    const edit = soccerTeamEdits[teamId];
    if (!edit) return;
    setSaving(true);
    try {
      const dramaThreshold = edit.config.drama_radar?.threshold ?? 7.0;
      await upsertFavTeam({
        ...team,
        drama_threshold: dramaThreshold,
        alert_type: edit.alert_type,
        paused: edit.paused,
        notify_at_kickoff: edit.notify_at_kickoff,
        config: edit.config,
        user_token: userToken,
      });
      setSoccerFavs(prev => prev ? {
        ...prev,
        teams: prev.teams.map(t => t.team_id === teamId
          ? { ...t, drama_threshold: dramaThreshold, alert_type: edit.alert_type, paused: edit.paused, notify_at_kickoff: edit.notify_at_kickoff, config: edit.config }
          : t),
      } : prev);
      flashSaved(`s-${teamId}`);
    } finally { setSaving(false); }
  };

  const removeSoccerTeam = (teamId: string, name: string) => {
    if (!userToken) return;
    confirmRemove(name, async () => {
      try {
        await deleteSoccerFavTeam(teamId, userToken);
      } catch (e) {
        showFailure(e);
        return;
      }
      unfollowTeam(teamId).catch(() => {});
      setSoccerFavs(prev => prev ? { ...prev, teams: prev.teams.filter(t => t.team_id !== teamId) } : prev);
      setSoccerTeamEdits(prev => { const n = { ...prev }; delete n[teamId]; return n; });
    });
  };

  const togglePauseSoccerTeam = async (teamId: string) => {
    if (!requireToken()) return;
    const edit = soccerTeamEdits[teamId];
    if (!edit) return;
    const next = !edit.paused;
    setSoccerTeamEdits(prev => ({ ...prev, [teamId]: { ...edit, paused: next } }));
    const team = soccerFavs?.teams.find(t => t.team_id === teamId);
    if (team) {
      try {
        await upsertFavTeam({ ...team, paused: next, user_token: userToken });
      } catch (e) {
        setSoccerTeamEdits(prev => ({ ...prev, [teamId]: edit }));
        showFailure(e);
        return;
      }
    }
    setSoccerFavs(prev => prev ? { ...prev, teams: prev.teams.map(t => t.team_id === teamId ? { ...t, paused: next } : t) } : prev);
  };

  const removeSoccerPlayer = (playerId: string, name: string) => {
    if (!userToken) return;
    confirmRemove(name, async () => {
      try {
        await deleteSoccerFavPlayer(playerId, userToken);
      } catch (e) {
        showFailure(e);
        return;
      }
      setSoccerFavs(prev => prev ? { ...prev, players: prev.players.filter(p => p.player_id !== playerId) } : prev);
    });
  };

  // ── Soccer team add modal ─────────────────────────────────────────────
  const openSoccerTeamModal = () => {
    setPickedSoccerTeam(null);
    setSoccerTeamSearch('');
    setSoccerTeamResults([]);
    setSoccerPickerLeague('premier_league');
    setNewSoccerConfig(defaultFollowConfig());
    setNewSoccerAlertType('silent');
    setNewSoccerNotifyKickoff(false);
    setSoccerTeamModalVisible(true);
  };
  const closeSoccerTeamModal = () => {
    setSoccerTeamModalVisible(false);
    setPickedSoccerTeam(null);
    setSoccerTeamSearch('');
    setSoccerTeamResults([]);
  };
  const confirmAddSoccerTeam = async () => {
    if (!pickedSoccerTeam || !requireToken()) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setSaving(true);
    try {
      const dramaThreshold = newSoccerConfig.drama_radar?.threshold ?? 7.0;
      await upsertFavTeam({
        team_id: pickedSoccerTeam.id,
        team_name: pickedSoccerTeam.name,
        team_ids: pickedSoccerTeam.ids,
        drama_threshold: dramaThreshold,
        alert_type: newSoccerAlertType,
        paused: false,
        notify_at_kickoff: newSoccerNotifyKickoff,
        config: newSoccerConfig,
        user_token: userToken,
      });
      // Sync to local follow store so the feed shows this team's games immediately.
      followTeam({
        id: pickedSoccerTeam.id,
        name: pickedSoccerTeam.name,
        sport: 'football',
        altIds: pickedSoccerTeam.ids ?? [],
      }).catch(() => {});
      const newTeam: SoccerFavTeam = {
        team_id: pickedSoccerTeam.id,
        team_name: pickedSoccerTeam.name,
        team_ids: pickedSoccerTeam.ids,
        drama_threshold: dramaThreshold,
        alert_type: newSoccerAlertType,
        paused: false,
        notify_at_kickoff: newSoccerNotifyKickoff,
        config: newSoccerConfig,
      };
      setSoccerFavs(prev => prev
        ? { ...prev, teams: [...prev.teams.filter(t => t.team_id !== pickedSoccerTeam.id), newTeam] }
        : { teams: [newTeam], players: [], competitions: [] });
      setSoccerTeamEdits(prev => ({
        ...prev,
        [pickedSoccerTeam.id]: { config: newSoccerConfig, alert_type: newSoccerAlertType, paused: false, notify_at_kickoff: newSoccerNotifyKickoff },
      }));
      closeSoccerTeamModal();
    } finally { setSaving(false); }
  };

  // ── Soccer player add modal ───────────────────────────────────────────
  const openSoccerPlayerModal = () => {
    setPickedWcTeam(null);
    setWcSquadPlayers([]);
    setPickedSoccerPlayer(null);
    setSoccerPlayerSearch('');
    setNewSoccerPlayerAlertType('silent');
    setSoccerPlayerModalVisible(true);
  };
  const closeSoccerPlayerModal = () => {
    setSoccerPlayerModalVisible(false);
    setPickedWcTeam(null);
    setWcSquadPlayers([]);
    setPickedSoccerPlayer(null);
    setSoccerPlayerSearch('');
  };
  const confirmAddSoccerPlayer = async () => {
    if (!pickedSoccerPlayer || !requireToken()) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setSaving(true);
    try {
      await upsertFavPlayer({
        player_id: pickedSoccerPlayer.id,
        player_name: pickedSoccerPlayer.name,
        team_id: pickedSoccerPlayer.team_id,
        alert_type: newSoccerPlayerAlertType,
        paused: false,
        user_token: userToken,
      });
      const newPlayer: SoccerFavPlayer = {
        player_id: pickedSoccerPlayer.id,
        player_name: pickedSoccerPlayer.name,
        team_id: pickedSoccerPlayer.team_id,
        alert_type: newSoccerPlayerAlertType,
        paused: false,
      };
      setSoccerFavs(prev => prev
        ? { ...prev, players: [...prev.players.filter(p => p.player_id !== pickedSoccerPlayer.id), newPlayer] }
        : { teams: [], players: [newPlayer], competitions: [] });
      closeSoccerPlayerModal();
    } finally { setSaving(false); }
  };

  // ── Modal helpers ─────────────────────────────────────────────────────
  const openTeamModal = () => {
    setPickedTeam(null);
    setPickerLeague('nba');
    setPickerSearch('');
    setNewTeamMaxDiff(5);
    setNewTeamStartQ('4');
    setNewTeamAlertType('silent');
    setNewTeamBroadcastOnly(false);
    setNewTeamNoCondition(false);
    setTeamModalVisible(true);
  };
  const closeTeamModal = () => { setTeamModalVisible(false); setPickedTeam(null); };

  const openPlayerModal = () => {
    setPickedTeamForPlayer(null);
    setPickedPlayer(null);
    setPickerLeague('nba');
    setPickerSearch('');
    setPlayerModalVisible(true);
  };
  const closePlayerModal = () => {
    setPlayerModalVisible(false);
    setPickedTeamForPlayer(null);
    setPickedPlayer(null);
    setNewTotalPtsEnabled(false);
    setNewTotalPts(40);
    setNewHotStartEnabled(false);
    setNewHotStartQ('1');
    setNewHotStartPts(15);
    setNewTdWatch(false);
    setNewPlayerAlertType('silent');
    setNewPlayerBroadcastOnly(false);
  };

  // ── Derived ───────────────────────────────────────────────────────────
  const favTeamIds   = new Set(settings?.FavoriteTeams?.map(ft => ft.team_id) ?? []);
  const favPlayerIds = new Set(Object.keys(settings?.FavoritePlayers ?? {}));

  const allFavs = [...(settings?.FavoriteTeams ?? []), ...Object.values(settings?.FavoritePlayers ?? {})];
  const hasFavs = allFavs.length > 0;
  const allPaused = hasFavs && allFavs.every(f => f.paused);

  if (loading) {
    // The same header as below, with placeholder rows under it, so the screen
    // doesn't open on a bare spinner and then jump.
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: C.bg }]}>
        <View style={[styles.header, { borderBottomColor: C.border }]}>
          <HamburgerButton />
          <Text style={[styles.headerTitle, { color: C.textPrimary }]}>{t('fav.title')}</Text>
          <View style={{ width: 44 }} />
        </View>
        <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
          {[0, 1, 2, 3].map(i => <SkeletonAlarmCard key={i} />)}
        </View>
      </SafeAreaView>
    );
  }

  const radar    = settings?.GlobalGameRadar;
  const hist     = settings?.HistoricalMode;
  const histCats = hist?.categories;

  const FAV_TABS: { id: FavTab; label: string; icon: IoniconName }[] = [
    { id: 'basketball', label: t('fav.tab.basketball'), icon: 'basketball-outline' },
    { id: 'football',   label: t('fav.tab.football'),   icon: 'earth-outline'     },
    { id: 'radar',      label: t('fav.tab.radar'),      icon: 'radio-outline'     },
    { id: 'historical', label: t('fav.tab.historical'), icon: 'time-outline'      },
  ];

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: C.bg }]}>
      <View style={[styles.header, { borderBottomColor: C.border }]}>
        <HamburgerButton />
        <Text style={[styles.headerTitle, { color: C.textPrimary }]}>{t('fav.title')}</Text>
        <View style={{ width: 44 }} />
      </View>

      {hasFavs && (
        <TouchableOpacity
          style={[styles.pauseAllBtn, allPaused && styles.pauseAllBtnResume]}
          onPress={() => pauseAllFavorites(!allPaused)}
        >
          <Ionicons name={allPaused ? 'play-circle' : 'pause-circle'} size={20} color="#fff" />
          <Text style={styles.pauseAllBtnText}>
            {allPaused ? t('fav.resumeAll') : t('fav.pauseAll')}
          </Text>
        </TouchableOpacity>
      )}

      {/* ── Tab bar ──────────────────────────────────────────────────── */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.favTabScroll}
        contentContainerStyle={styles.favTabPills}
      >
        {FAV_TABS.map(tab => (
          <FavPillButton
            key={tab.id}
            tab={tab}
            selected={activeTab === tab.id}
            onPress={() => setActiveTab(tab.id)}
            C={C}
            styles={styles}
          />
        ))}
      </ScrollView>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 48 }}
        keyboardShouldPersistTaps="handled"
      >

        {/* ══════════════════════════════════════════════════════════════
            BASKETBALL TEAMS TAB
        ══════════════════════════════════════════════════════════════ */}
        {activeTab === 'basketball' && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t('settings.favTeams')}</Text>
            <Text style={styles.sectionDesc}>{t('settings.favTeamsSub')}</Text>

            <TouchableOpacity style={styles.addRowBtn} onPress={openTeamModal}>
              <Ionicons name="add-circle-outline" size={20} color={C.accentBlue} />
              <Text style={styles.addRowBtnText}>{t('settings.addTeam')}</Text>
            </TouchableOpacity>

            {(settings?.FavoriteTeams ?? []).length === 0 ? (
              <Text style={styles.emptyHint}>{t('settings.noFavTeams')}</Text>
            ) : (
              settings!.FavoriteTeams.map(team => {
                const edit = teamEdits[team.team_id] ?? { max_diff: team.max_diff, start_quarter: String(team.start_quarter), alert_type: team.alert_type, broadcast_only: team.broadcast_only ?? false, notify_at_start: team.notify_at_start ?? false };
                // Changed here but not saved yet: the Update button lights up.
                const dirty = edit.max_diff !== team.max_diff
                  || edit.start_quarter !== String(team.start_quarter)
                  || edit.alert_type !== team.alert_type
                  || edit.broadcast_only !== (team.broadcast_only ?? false)
                  || edit.notify_at_start !== (team.notify_at_start ?? false);
                return (
                  <View key={team.team_id} style={styles.favCard}>
                    <View style={styles.favCardHeader}>
                      <BballTeamLogo team={allTeams.find(t => t.id === team.team_id)} logoMap={bbLogoMap} size={36} />
                      <Text style={styles.favName}>{isHebrew ? teamFullToHe(team.team_name) : team.team_name}</Text>
                      <TouchableOpacity
                        onPress={() => togglePauseTeam(team.team_id, team.paused ?? false)}
                        style={[styles.pauseBtn, team.paused ? styles.pauseBtnOff : styles.pauseBtnOn]}
                        accessibilityRole="switch"
                        accessibilityState={{ checked: !team.paused }}
                        accessibilityLabel={t('ux.a11y.alertsFor', isHebrew ? teamFullToHe(team.team_name) : team.team_name)}
                      >
                        <Text style={[styles.pauseBtnText, { color: team.paused ? C.textMuted : C.liveGreen }]}>{team.paused ? t('active.off') : t('active.on')}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => removeTeam(team.team_id, isHebrew ? teamFullToHe(team.team_name) : team.team_name)} style={styles.removeBtn}>
                        <Text style={styles.removeBtnText}>{t('settings.remove')}</Text>
                      </TouchableOpacity>
                    </View>

                    <View style={styles.noCondRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.inputLabel}>{t('alarm.anyScore')}</Text>
                        <Text style={styles.noCondSub}>{t('alarm.anyScoreSub')}</Text>
                      </View>
                      <BasketballToggle
                        value={edit.notify_at_start}
                        onValueChange={v => setTeamEdits(prev => ({ ...prev, [team.team_id]: { ...edit, notify_at_start: v } }))}
                      />
                    </View>

                    {!edit.notify_at_start && (
                      <>
                        <SliderField
                          label={t('settings.maxDiff')} min={1} max={25}
                          value={edit.max_diff}
                          onChange={v => setTeamEdits(prev => ({ ...prev, [team.team_id]: { ...edit, max_diff: v } }))}
                          styles={styles}
                        />
                      </>
                    )}

                    <Text style={styles.inputLabel}>{t('settings.startFrom')}</Text>
                    <QRow value={edit.start_quarter} onChange={q => setTeamEdits(prev => ({ ...prev, [team.team_id]: { ...edit, start_quarter: q } }))} styles={styles} />

                    <View style={styles.alertTypeRow}>
                      {(['alarm', 'silent'] as const).map(type => (
                        <TouchableOpacity key={type} style={[styles.alertTypeBtn, (edit.alert_type ?? 'silent') === type && styles.alertTypeBtnActive]} onPress={() => setTeamEdits(prev => ({ ...prev, [team.team_id]: { ...edit, alert_type: type } }))}>
                          <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                          <Text style={[styles.alertTypeText, (edit.alert_type ?? 'silent') === type && styles.alertTypeTextActive]}>{type === 'alarm' ? t('settings.alarm') : t('settings.silent')}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>

                    <View style={[styles.condCard, { marginTop: 8 }]}>
                      <View style={styles.condCardHeader}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.condCardTitle}>{t('settings.broadcastOnly')}</Text>
                          <Text style={styles.condCardSub}>{t('settings.broadcastOnlySub')}</Text>
                        </View>
                        <BasketballToggle value={edit.broadcast_only} onValueChange={v => setTeamEdits(prev => ({ ...prev, [team.team_id]: { ...edit, broadcast_only: v } }))} />
                      </View>
                    </View>

                    <TouchableOpacity style={[styles.updateBtn, dirty && styles.updateBtnDirty]} onPress={() => updateExistingTeam(team)} disabled={saving}>
                      <Text style={[styles.updateBtnText, dirty && styles.updateBtnTextDirty, savedId === team.team_id && styles.savedBtnText]}>
                        {savedId === team.team_id ? t('settings.saved') : dirty ? t('ux.fav.saveChanges') : t('settings.update')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
              })
            )}
          </View>
        )}

        {/* ══════════════════════════════════════════════════════════════
            BASKETBALL PLAYERS (same tab as bbTeams)
        ══════════════════════════════════════════════════════════════ */}
        {activeTab === 'basketball' && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t('settings.favPlayers')}</Text>
            <Text style={styles.sectionDesc}>{t('settings.favPlayersSub')}</Text>

            <TouchableOpacity style={styles.addRowBtn} onPress={openPlayerModal}>
              <Ionicons name="add-circle-outline" size={20} color={C.accentBlue} />
              <Text style={styles.addRowBtnText}>{t('settings.addPlayer')}</Text>
            </TouchableOpacity>

            {Object.keys(settings?.FavoritePlayers ?? {}).length === 0 ? (
              <Text style={styles.emptyHint}>{t('settings.noFavPlayers')}</Text>
            ) : (
              Object.entries(settings!.FavoritePlayers).map(([pid, p]) => {
                const saved = {
                  totalPtsEnabled: p.total_pts     != null,
                  total_pts:       p.total_pts     ?? 40,
                  hotStartEnabled: p.early_pts != null && p.early_pts_q != null,
                  early_pts_q:     String(p.early_pts_q   ?? 1),
                  early_pts:       p.early_pts ?? 15,
                  td_watch:        p.td_watch ?? false,
                  alert_type:      p.alert_type ?? 'silent',
                  broadcast_only:  p.broadcast_only ?? false,
                };
                const edit = playerEdits[pid] ?? saved;
                // Changed here but not saved yet: the Update button lights up.
                const dirty = playerEdits[pid] != null && JSON.stringify(edit) !== JSON.stringify(saved);
                const setEdit = (patch: Partial<typeof edit>) =>
                  setPlayerEdits(prev => ({ ...prev, [pid]: { ...edit, ...patch } }));

                return (
                  <View key={pid} style={styles.favCard}>
                    <View style={styles.favCardHeader}>
                      <Text style={styles.favName}>{p.name}</Text>
                      <TouchableOpacity
                        onPress={() => togglePausePlayer(pid, p.paused ?? false)}
                        style={[styles.pauseBtn, p.paused ? styles.pauseBtnOff : styles.pauseBtnOn]}
                        accessibilityRole="switch"
                        accessibilityState={{ checked: !p.paused }}
                        accessibilityLabel={t('ux.a11y.alertsFor', p.name)}
                      >
                        <Text style={[styles.pauseBtnText, { color: p.paused ? C.textMuted : C.liveGreen }]}>{p.paused ? t('active.off') : t('active.on')}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => removePlayer(pid, p.name)} style={styles.removeBtn}>
                        <Text style={styles.removeBtnText}>{t('settings.remove')}</Text>
                      </TouchableOpacity>
                    </View>

                    <View style={styles.condCard}>
                      <View style={styles.condCardHeader}>
                        <View style={{ flex: 1 }}><Text style={styles.condCardTitle}>{t('settings.totalPtsAlert')}</Text></View>
                        <BasketballToggle value={edit.totalPtsEnabled} onValueChange={v => setEdit({ totalPtsEnabled: v })} />
                      </View>
                      {edit.totalPtsEnabled && (
                        <>
                          <SliderField label={t('settings.ptsThreshold')} min={1} max={80} value={edit.total_pts} onChange={v => setEdit({ total_pts: v })} styles={styles} rowStyle={{ marginTop: 10 }} />
                        </>
                      )}
                    </View>

                    <View style={styles.condCard}>
                      <View style={styles.condCardHeader}>
                        <View style={{ flex: 1 }}><Text style={styles.condCardTitle}>{t('settings.earlyPtsAlert')}</Text></View>
                        <BasketballToggle value={edit.hotStartEnabled} onValueChange={v => setEdit({ hotStartEnabled: v })} />
                      </View>
                      {edit.hotStartEnabled && (
                        <>
                          <SliderField label={t('settings.ptsThreshold')} min={1} max={80} value={edit.early_pts} onChange={v => setEdit({ early_pts: v })} styles={styles} rowStyle={{ marginTop: 10 }} />
                          <Text style={styles.inputLabel}>{t('settings.byEndOfQ')}</Text>
                          <QRow value={edit.early_pts_q} onChange={q => setEdit({ early_pts_q: q })} quarters={['1', '2', '3']} styles={styles} />
                        </>
                      )}
                    </View>

                    <View style={styles.condCard}>
                      <View style={styles.condCardHeader}>
                        <View style={{ flex: 1 }}><Text style={styles.condCardTitle}>{t('settings.tripleDouble')}</Text></View>
                        <BasketballToggle value={edit.td_watch} onValueChange={v => setEdit({ td_watch: v })} />
                      </View>
                    </View>

                    <View style={styles.condCard}>
                      <View style={styles.condCardHeader}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.condCardTitle}>{t('settings.broadcastOnly')}</Text>
                          <Text style={styles.condCardSub}>{t('settings.broadcastOnlySub')}</Text>
                        </View>
                        <BasketballToggle value={edit.broadcast_only} onValueChange={v => setEdit({ broadcast_only: v })} />
                      </View>
                    </View>

                    <View style={styles.alertTypeRow}>
                      {(['alarm', 'silent'] as const).map(type => (
                        <TouchableOpacity key={type} style={[styles.alertTypeBtn, (edit.alert_type ?? 'silent') === type && styles.alertTypeBtnActive]} onPress={() => setEdit({ alert_type: type })}>
                          <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                          <Text style={[styles.alertTypeText, (edit.alert_type ?? 'silent') === type && styles.alertTypeTextActive]}>{type === 'alarm' ? t('settings.alarm') : t('settings.silent')}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>

                    <TouchableOpacity style={[styles.updateBtn, { marginTop: 4 }, dirty && styles.updateBtnDirty]} onPress={() => savePlayerSettings(pid, p.name, edit.alert_type ?? p.alert_type)} disabled={saving}>
                      <Text style={[styles.updateBtnText, dirty && styles.updateBtnTextDirty, savedId === pid && styles.savedBtnText]}>
                        {savedId === pid ? t('settings.saved') : dirty ? t('ux.fav.saveChanges') : t('settings.update')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
              })
            )}
          </View>
        )}

        {/* ══════════════════════════════════════════════════════════════
            SOCCER TEAMS TAB
        ══════════════════════════════════════════════════════════════ */}
        {activeTab === 'football' && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t('soccer.favorites.teams')}</Text>
            <Text style={styles.sectionDesc}>{t('soccer.favorites.teamsSub')}</Text>

            <TouchableOpacity style={styles.addRowBtn} onPress={openSoccerTeamModal}>
              <Ionicons name="add-circle-outline" size={20} color={C.accentBlue} />
              <Text style={styles.addRowBtnText}>{t('soccer.favorites.addTeam')}</Text>
            </TouchableOpacity>

            {!soccerFavs || soccerFavs.teams.length === 0 ? (
              <Text style={styles.emptyHint}>{t('soccer.favorites.noTeams')}</Text>
            ) : (
              soccerFavs.teams.map(team => {
                const edit = soccerTeamEdits[team.team_id] ?? { config: parseServerConfig(team), alert_type: team.alert_type, paused: team.paused, notify_at_kickoff: team.notify_at_kickoff ?? false };
                return (
                  <View key={team.team_id} style={styles.favCard}>
                    <View style={styles.favCardHeader}>
                      <SoccerTeamLogo
                        teamId={team.team_id}
                        teamIds={team.team_ids}
                        name={team.team_name ?? team.team_id}
                        crestMap={teamCrestMap}
                        size={36}
                      />
                      <Text style={styles.favName}>{team.team_name ?? team.team_id}</Text>
                      <TouchableOpacity
                        onPress={() => togglePauseSoccerTeam(team.team_id)}
                        style={[styles.pauseBtn, edit.paused ? styles.pauseBtnOff : styles.pauseBtnOn]}
                        accessibilityRole="switch"
                        accessibilityState={{ checked: !edit.paused }}
                        accessibilityLabel={t('ux.a11y.alertsFor', team.team_name ?? team.team_id)}
                      >
                        <Text style={[styles.pauseBtnText, { color: edit.paused ? C.textMuted : C.liveGreen }]}>{edit.paused ? t('active.off') : t('active.on')}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => removeSoccerTeam(team.team_id, team.team_name ?? team.team_id)} style={styles.removeBtn}>
                        <Text style={styles.removeBtnText}>{t('settings.remove')}</Text>
                      </TouchableOpacity>
                    </View>

                    <SoccerCriteriaEditor
                      config={edit.config}
                      notifyAtKickoff={edit.notify_at_kickoff}
                      onChangeConfig={cfg => setSoccerTeamEdits(prev => ({ ...prev, [team.team_id]: { ...edit, config: cfg } }))}
                      onChangeNotifyAtKickoff={v => setSoccerTeamEdits(prev => ({ ...prev, [team.team_id]: { ...edit, notify_at_kickoff: v } }))}
                      colors={C}
                      t={t}
                    />

                    <View style={styles.alertTypeRow}>
                      {(['alarm', 'silent'] as const).map(type => (
                        <TouchableOpacity key={type} style={[styles.alertTypeBtn, edit.alert_type === type && styles.alertTypeBtnActive]} onPress={() => setSoccerTeamEdits(prev => ({ ...prev, [team.team_id]: { ...edit, alert_type: type } }))}>
                          <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                          <Text style={[styles.alertTypeText, edit.alert_type === type && styles.alertTypeTextActive]}>{type === 'alarm' ? t('settings.alarm') : t('settings.silent')}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>

                    <TouchableOpacity style={styles.updateBtn} onPress={() => saveSoccerTeam(team.team_id)} disabled={saving}>
                      <Text style={[styles.updateBtnText, savedId === `s-${team.team_id}` && styles.savedBtnText]}>
                        {savedId === `s-${team.team_id}` ? t('settings.saved') : t('settings.update')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
              })
            )}
          </View>
        )}

        {/* ══════════════════════════════════════════════════════════════
            SOCCER PLAYERS (same tab as soccerTeams)
        ══════════════════════════════════════════════════════════════ */}
        {activeTab === 'football' && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t('soccer.favorites.players')}</Text>
            <Text style={styles.sectionDesc}>{t('soccer.favorites.playersSub')}</Text>

            <TouchableOpacity style={styles.addRowBtn} onPress={openSoccerPlayerModal}>
              <Ionicons name="add-circle-outline" size={20} color={C.accentBlue} />
              <Text style={styles.addRowBtnText}>{t('soccer.favorites.addPlayer')}</Text>
            </TouchableOpacity>

            {!soccerFavs || soccerFavs.players.length === 0 ? (
              <Text style={styles.emptyHint}>{t('soccer.favorites.noPlayers')}</Text>
            ) : (
              soccerFavs.players.map(player => (
                <View key={player.player_id} style={styles.favCard}>
                  <View style={styles.favCardHeader}>
                    <View style={styles.playerInitialBadge}>
                      <Ionicons name="person" size={18} color={C.textMuted} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.favName}>{player.player_name ?? player.player_id}</Text>
                      {player.team_id && <Text style={styles.pickerRowSub}>{player.team_id}</Text>}
                    </View>
                    <View style={[styles.alertTypePill, { borderColor: player.alert_type === 'alarm' ? C.red : C.border }]}>
                      <Ionicons
                        name={player.alert_type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'}
                        size={15}
                        color={player.alert_type === 'alarm' ? C.red : C.textMuted}
                      />
                    </View>
                    <TouchableOpacity onPress={() => removeSoccerPlayer(player.player_id, player.player_name ?? player.player_id)} style={styles.removeBtn}>
                      <Text style={styles.removeBtnText}>{t('settings.remove')}</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ))
            )}
          </View>
        )}

        {/* ══════════════════════════════════════════════════════════════
            RADAR TAB
        ══════════════════════════════════════════════════════════════ */}
        {activeTab === 'radar' && (<>

          {/* ── Basketball Radar ──────────────────────────────────────── */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t('ux.radar.bbTitle')}</Text>
            <Text style={styles.sectionDesc}>{t('settings.radarSub')}</Text>

            <View style={styles.switchRow}>
              <Text style={styles.rowLabel}>{t('settings.enableRadar')}</Text>
              <BasketballToggle value={radar?.enabled ?? false} onValueChange={v => { signal('Radar.Toggled', { enabled: String(v), mode: radar?.alert_type ?? 'silent', maxDiff: String(radar?.max_diff ?? 5), leagueCount: String(radar?.leagues?.length ?? 1) }); patchGlobalRadar({ enabled: v }); }} />
            </View>

            <View style={[styles.alertTypeRow, !radar?.enabled && { opacity: 0.4 }]}>
              {(['alarm', 'silent'] as const).map(type => (
                <TouchableOpacity key={type} activeOpacity={1} disabled={!radar?.enabled} style={[styles.alertTypeBtn, (radar?.alert_type ?? 'silent') === type && styles.alertTypeBtnActive]} onPress={() => patchGlobalRadar({ alert_type: type })}>
                  <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                  <Text style={[styles.alertTypeText, (radar?.alert_type ?? 'silent') === type && styles.alertTypeTextActive]}>{type === 'alarm' ? t('settings.alarm') : t('settings.silent')}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {radar?.enabled && (
              <>
                <Text style={[styles.inputLabel, { marginTop: 12 }]}>{t('ux.search.leagues')}</Text>
                <View style={styles.radarLeagueRow}>
                  {LEAGUES.map(lg => {
                    const active = radarLeagues.includes(lg.id);
                    return (
                      <TouchableOpacity key={lg.id} style={[styles.radarLeaguePill, active && styles.radarLeaguePillActive]} onPress={() => { if (active && radarLeagues.length === 1) return; const next = active ? radarLeagues.filter(l => l !== lg.id) : [...radarLeagues, lg.id]; setRadarLeagues(next); patchGlobalRadar({ leagues: next }); }}>
                        {active && <Ionicons name="checkmark" size={13} color={C.orange} />}
                        <Text style={[styles.radarLeaguePillText, active && styles.radarLeaguePillTextActive]}>{lg.label}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <SliderField label={t('settings.maxDiff')} min={1} max={25} value={Number(radarMaxDiff)} onChange={v => setRadarMaxDiff(String(v))} styles={styles} />
                <Text style={styles.inputLabel}>{t('settings.startFrom')}</Text>
                <QRow value={radarStartQ} onChange={setRadarStartQ} styles={styles} />
                <TouchableOpacity style={styles.updateBtn} onPress={() => patchGlobalRadar({ max_diff: parseInt(radarMaxDiff, 10) || 5, start_quarter: parseInt(radarStartQ, 10) || 4, leagues: radarLeagues })} disabled={saving}>
                  <Text style={[styles.updateBtnText, savedId === 'radar' && styles.savedBtnText]}>
                    {saving ? t('settings.saving') : savedId === 'radar' ? t('settings.saved') : t('settings.saveRadar')}
                  </Text>
                </TouchableOpacity>
              </>
            )}

            <View style={[styles.switchRow, { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderColor: C.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowLabel}>{t('settings.radarStatus')}</Text>
                <Text style={styles.rowSub}>{radarRunning ? t('settings.radarRunning') : t('settings.radarStopped')}</Text>
              </View>
              <View style={[styles.statusDot, { backgroundColor: radarRunning ? C.liveGreen : C.border }]} />
            </View>
          </View>

          {/* ── Football / World Cup Radar ───────────────────────────── */}
          {(() => {
            const wcEdit   = compEdits['world_cup'] ?? { drama_threshold: 7.0, alert_type: 'silent' as const };
            const wcEnabled = !!(soccerFavs?.competitions?.some(c => c.competition_id === 'world_cup'));
            const drBand   = wcEdit.drama_threshold >= 8 ? C.orange : wcEdit.drama_threshold >= 5 ? C.accentBlue : C.textMuted;
            const bandLabel = wcEdit.drama_threshold >= 8 ? t('drama.band.mustWatch') : wcEdit.drama_threshold >= 5 ? t('drama.band.worthLooking') : t('drama.band.quiet');

            const toggleWcRadar = (enabled: boolean) => {
              if (!requireToken()) return;
              // Optimistic: update UI immediately
              if (enabled) {
                setSoccerFavs(prev => {
                  const comps = prev?.competitions ?? [];
                  if (comps.some(c => c.competition_id === 'world_cup')) return prev;
                  return { teams: prev?.teams ?? [], players: prev?.players ?? [], competitions: [...comps, { competition_id: 'world_cup', drama_threshold: wcEdit.drama_threshold, alert_type: wcEdit.alert_type }] };
                });
                upsertFavCompetition({ userToken, competitionId: 'world_cup', dramaThreshold: wcEdit.drama_threshold, alertType: wcEdit.alert_type }).catch(() => {});
              } else {
                setSoccerFavs(prev => prev ? { ...prev, competitions: prev.competitions.filter(c => c.competition_id !== 'world_cup') } : prev);
                deleteFavCompetition('world_cup', userToken).catch(() => {});
              }
              Haptics.selectionAsync();
            };

            const saveWcRadar = async () => {
              if (!requireToken()) return;
              setSaving(true);
              try {
                await upsertFavCompetition({ userToken, competitionId: 'world_cup', dramaThreshold: wcEdit.drama_threshold, alertType: wcEdit.alert_type });
                setSoccerFavs(prev => prev ? {
                  ...prev,
                  competitions: wcEnabled
                    ? prev.competitions.map(c => c.competition_id === 'world_cup' ? { ...c, drama_threshold: wcEdit.drama_threshold, alert_type: wcEdit.alert_type } : c)
                    : [...prev.competitions, { competition_id: 'world_cup', drama_threshold: wcEdit.drama_threshold, alert_type: wcEdit.alert_type }],
                } : prev);
                Haptics.selectionAsync();
                flashSaved('wc-radar');
              } finally { setSaving(false); }
            };

            return (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>{t('fav.wc.title')}</Text>
                <Text style={styles.sectionDesc}>{t('soccer.favorites.wcSub')}</Text>

                <View style={styles.switchRow}>
                  <Text style={styles.rowLabel}>{t('fav.wc.enable')}</Text>
                  <BasketballToggle value={wcEnabled} onValueChange={toggleWcRadar} emoji="⚽" />
                </View>

                <View style={[styles.alertTypeRow, !wcEnabled && { opacity: 0.4 }]}>
                  {(['alarm', 'silent'] as const).map(type => (
                    <TouchableOpacity key={type} activeOpacity={1} disabled={!wcEnabled}
                      style={[styles.alertTypeBtn, wcEdit.alert_type === type && styles.alertTypeBtnActive]}
                      onPress={() => setCompEdits(prev => ({ ...prev, 'world_cup': { ...wcEdit, alert_type: type } }))}>
                      <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                      <Text style={[styles.alertTypeText, wcEdit.alert_type === type && styles.alertTypeTextActive]}>{type === 'alarm' ? t('settings.alarm') : t('settings.silent')}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {wcEnabled && (
                  <>
                    <View style={styles.sliderRow}>
                      <Text style={styles.inputLabel}>{t('drama.radar.threshold')}</Text>
                      <Text style={[styles.sliderValue, { color: drBand }]}>{wcEdit.drama_threshold.toFixed(1)}</Text>
                    </View>
                    <Slider
                      style={styles.slider}
                      minimumValue={5.0} maximumValue={9.5} step={0.5}
                      value={wcEdit.drama_threshold}
                      onValueChange={v => setCompEdits(prev => ({ ...prev, 'world_cup': { ...wcEdit, drama_threshold: v } }))}
                      minimumTrackTintColor={drBand} maximumTrackTintColor={C.border} thumbTintColor={drBand}
                    />
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                      <Text style={[styles.rowSub, { fontSize: 10 }]}>5.0</Text>
                      <Text style={[styles.rowSub, { fontSize: 10, fontWeight: '800', color: drBand }]}>{bandLabel.toUpperCase()}</Text>
                      <Text style={[styles.rowSub, { fontSize: 10 }]}>9.5</Text>
                    </View>
                    <TouchableOpacity style={styles.updateBtn} onPress={saveWcRadar} disabled={saving}>
                      <Text style={[styles.updateBtnText, savedId === 'wc-radar' && styles.savedBtnText]}>
                        {saving ? t('settings.saving') : savedId === 'wc-radar' ? t('settings.saved') : t('settings.saveRadar')}
                      </Text>
                    </TouchableOpacity>
                  </>
                )}
              </View>
            );
          })()}
        </>)}

        {/* ══════════════════════════════════════════════════════════════
            HISTORICAL MODE TAB
        ══════════════════════════════════════════════════════════════ */}
        {activeTab === 'historical' && (<>

          {/* ── Basketball Historical ─────────────────────────────────── */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t('ux.hist.bbTitle')}</Text>
            <Text style={styles.sectionDesc}>{t('settings.historicalSub')}</Text>

            <View style={styles.switchRow}>
              <Text style={styles.rowLabel}>{t('settings.enableHistorical')}</Text>
              <BasketballToggle value={hist?.enabled ?? false} onValueChange={v => { signal('Historical.Toggled', { enabled: String(v), mode: (hist as any)?.alert_type ?? 'silent', scoring_40_half: String(hist?.categories?.scoring_40_half), threes_11: String(hist?.categories?.threes_11), quad_double: String(hist?.categories?.quad_double_threat) }); patchHistorical({ enabled: v }); }} />
            </View>

            <View style={[styles.alertTypeRow, !hist?.enabled && { opacity: 0.4 }]}>
              {(['alarm', 'silent'] as const).map(type => (
                <TouchableOpacity key={type} activeOpacity={1} disabled={!hist?.enabled} style={[styles.alertTypeBtn, ((hist as any)?.alert_type ?? 'silent') === type && styles.alertTypeBtnActive]} onPress={() => patchHistorical({ alert_type: type })}>
                  <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                  <Text style={[styles.alertTypeText, ((hist as any)?.alert_type ?? 'silent') === type && styles.alertTypeTextActive]}>{type === 'alarm' ? t('settings.alarm') : t('settings.silent')}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {hist?.enabled && (
              ([
                { key: 'scoring_40_half'    as const, label: t('settings.scoring40'),  sub: t('settings.scoring40Sub') },
                { key: 'threes_11'          as const, label: t('settings.threes11'),    sub: t('settings.threes11Sub') },
                { key: 'quad_double_threat' as const, label: t('settings.quadDouble'),  sub: t('settings.quadDoubleSub') },
              ] as const).map(({ key, label, sub }) => (
                <View key={key} style={styles.categoryRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowLabel}>{label}</Text>
                    <Text style={styles.rowSub}>{sub}</Text>
                  </View>
                  <BasketballToggle value={histCats?.[key] ?? false} onValueChange={v => patchHistorical({ categories: { [key]: v } })} />
                </View>
              ))
            )}
          </View>

          {/* ── Football Historical ───────────────────────────────────── */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>⚽ {t('hist.title').toUpperCase()}</Text>
            <Text style={styles.sectionDesc}>{t('hist.subtitle')}</Text>

            <View style={styles.switchRow}>
              <Text style={styles.rowLabel}>{t('hist.enable')}</Text>
              <BasketballToggle
                emoji="⚽"
                value={soccerHistoric?.enabled ?? false}
                onValueChange={v => patchSoccerHistoric({ enabled: v })}
              />
            </View>

            <View style={[styles.alertTypeRow, !(soccerHistoric?.enabled) && { opacity: 0.4 }]}>
              {(['alarm', 'silent'] as const).map(type => (
                <TouchableOpacity
                  key={type}
                  activeOpacity={1}
                  disabled={!soccerHistoric?.enabled}
                  style={[styles.alertTypeBtn, (soccerHistoric?.alert_type ?? 'silent') === type && styles.alertTypeBtnActive]}
                  onPress={() => patchSoccerHistoric({ alert_type: type })}
                >
                  <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                  <Text style={[styles.alertTypeText, (soccerHistoric?.alert_type ?? 'silent') === type && styles.alertTypeTextActive]}>
                    {type === 'alarm' ? t('settings.alarm') : t('settings.silent')}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {soccerHistoric?.enabled && SOCCER_HISTORIC_GROUPS.map(group => (
              <View key={group.key} style={{ marginTop: 16 }}>
                <Text style={[styles.sectionTitle, { fontSize: 10, marginBottom: 6 }]}>
                  {t(`hist.group.${group.key}` as any)}
                </Text>
                {group.categories.map(({ key, labelKey, subKey }) => (
                  <View key={key} style={styles.categoryRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowLabel}>{t(labelKey as any)}</Text>
                      <Text style={styles.rowSub}>{t(subKey as any)}</Text>
                    </View>
                    <BasketballToggle
                      emoji="⚽"
                      value={soccerHistoric.categories[key] ?? false}
                      onValueChange={v => patchSoccerHistoric({ categories: { [key]: v } })}
                    />
                  </View>
                ))}
              </View>
            ))}
          </View>
        </>)}

      </ScrollView>

      {/* ═══════════════════════════════════════════════════════════════
          ADD TEAM MODAL
      ═══════════════════════════════════════════════════════════════ */}
      <Modal
        visible={teamModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => (pickedTeam ? setPickedTeam(null) : closeTeamModal())}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: insets.bottom }]}>
            <View style={styles.modalHeader}>
              {pickedTeam ? (
                <TouchableOpacity onPress={() => setPickedTeam(null)} style={styles.backBtn}>
                  <Ionicons name="arrow-back" size={20} color={C.accentBlue} />
                  <Text style={styles.backBtnText}>{t('ux.fav.teams')}</Text>
                </TouchableOpacity>
              ) : <View style={{ width: 70 }} />}
              <Text style={styles.modalTitle}>
                {pickedTeam ? pickedTeam.abbreviation : t('settings.selectTeam')}
              </Text>
              <TouchableOpacity onPress={closeTeamModal} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel={t('ux.a11y.close')}>
                <Ionicons name="close" size={22} color={C.textMuted} />
              </TouchableOpacity>
            </View>

            {!pickedTeam && (
              <>
                {/* Search bar */}
                <View style={styles.searchBar}>
                  <Ionicons name="search" size={16} color={C.textMuted} />
                  <TextInput
                    style={styles.searchInput}
                    placeholder={t('ux.fav.searchTeam')}
                    placeholderTextColor={C.textMuted}
                    value={pickerSearch}
                    onChangeText={setPickerSearch}
                    autoCorrect={false}
                    autoCapitalize="none"
                  />
                  {pickerSearch.length > 0 && (
                    <TouchableOpacity onPress={() => setPickerSearch('')} accessibilityRole="button" accessibilityLabel={t('ux.a11y.clearSearch')}>
                      <Ionicons name="close-circle" size={16} color={C.textMuted} />
                    </TouchableOpacity>
                  )}
                </View>

                {/* League pills */}
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pickerLeagueScroll} contentContainerStyle={styles.pickerLeaguePills}>
                  {LEAGUES.map(lg => (
                    <TouchableOpacity
                      key={lg.id}
                      style={[styles.pickerLeaguePill, pickerLeague === lg.id && styles.pickerLeaguePillActive]}
                      onPress={() => { setPickerLeague(lg.id); setPickerSearch(''); }}
                    >
                      <Text style={[styles.pickerLeaguePillText, pickerLeague === lg.id && styles.pickerLeaguePillTextActive]}>
                        {lg.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>

                <FlatList
                  data={allTeams.filter(tm => {
                    const matchLeague = pickerSearch.length > 0 || tm.league === pickerLeague;
                    const matchSearch = pickerSearch.length === 0 ||
                      tm.name.toLowerCase().includes(pickerSearch.toLowerCase()) ||
                      tm.abbreviation.toLowerCase().includes(pickerSearch.toLowerCase());
                    return matchLeague && matchSearch;
                  })}
                  keyExtractor={item => item.id}
                  initialNumToRender={15} maxToRenderPerBatch={10} windowSize={5}
                  renderItem={({ item: team }) => {
                    const isFav = favTeamIds.has(team.id);
                    return (
                      <TouchableOpacity style={styles.pickerRow} onPress={() => setPickedTeam(team)}>
                        <BballTeamLogo team={team} logoMap={bbLogoMap} size={28} />
                        <Text style={styles.pickerRowText}>{isHebrew ? teamFullToHe(team.name) : team.name}</Text>
                        <View style={styles.pickerRowRight}>
                          {isFav && <Text style={styles.savedBadge}>{t('settings.savedBadge')}</Text>}
                          <Text style={styles.pickerRowAbbr}>{team.abbreviation}</Text>
                          <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
                        </View>
                      </TouchableOpacity>
                    );
                  }}
                  ItemSeparatorComponent={ListSeparator}
                  contentContainerStyle={{ paddingBottom: 24 }}
                />
              </>
            )}

            {pickedTeam && (
              <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
                <View style={styles.configArea}>
                  <View style={styles.configTitleRow}>
                    <BballTeamLogo team={pickedTeam} logoMap={bbLogoMap} size={36} />
                    <Text style={styles.configTitle}>{isHebrew ? teamFullToHe(pickedTeam.name) : pickedTeam.name}</Text>
                  </View>
                  <Text style={styles.configSub}>{t('settings.configSub')}</Text>

                  <View style={styles.noCondRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.inputLabel}>{t('alarm.anyScore')}</Text>
                      <Text style={styles.noCondSub}>{t('alarm.anyScoreSub')}</Text>
                    </View>
                    <BasketballToggle value={newTeamNoCondition} onValueChange={setNewTeamNoCondition} />
                  </View>

                  {!newTeamNoCondition && (
                    <>
                      <SliderField label={t('settings.maxDiff')} min={1} max={25} value={newTeamMaxDiff} onChange={setNewTeamMaxDiff} styles={styles} />
                    </>
                  )}

                  <Text style={styles.inputLabel}>{t('settings.startFrom')}</Text>
                  <QRow value={newTeamStartQ} onChange={setNewTeamStartQ} styles={styles} />

                  <View style={styles.alertTypeRow}>
                    {(['alarm', 'silent'] as const).map(type => (
                      <TouchableOpacity
                        key={type}
                        style={[styles.alertTypeBtn, newTeamAlertType === type && styles.alertTypeBtnActive]}
                        onPress={() => setNewTeamAlertType(type)}
                      >
                        <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                        <Text style={[styles.alertTypeText, newTeamAlertType === type && styles.alertTypeTextActive]}>
                          {type === 'alarm' ? t('settings.alarm') : t('settings.silent')}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  <View style={[styles.condCard, { marginTop: 8 }]}>
                    <View style={styles.condCardHeader}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.condCardTitle}>{t('settings.broadcastOnly')}</Text>
                        <Text style={styles.condCardSub}>{t('settings.broadcastOnlySub')}</Text>
                      </View>
                      <BasketballToggle value={newTeamBroadcastOnly} onValueChange={setNewTeamBroadcastOnly} />
                    </View>
                  </View>

                  <View style={styles.configSummary}>
                    <Ionicons name="information-circle-outline" size={14} color={C.textMuted} />
                    <Text style={styles.configSummaryText}>
                      {newTeamNoCondition
                        ? t('ux.fav.firesAtStart', qName(newTeamStartQ, t))
                        : t('ux.fav.firesWhenDiff', newTeamMaxDiff || 5, qName(newTeamStartQ, t), qFromLabel(newTeamStartQ, t))}
                    </Text>
                  </View>

                  <TouchableOpacity
                    style={[styles.confirmBtn, saving && styles.confirmBtnDisabled]}
                    onPress={confirmAddTeam} disabled={saving}
                  >
                    <Text style={styles.confirmBtnText}>
                      {saving ? t('settings.saving') : t('settings.addTeamBtn', isHebrew ? teamFullToHe(pickedTeam.name) : pickedTeam.abbreviation)}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.cancelBtn} onPress={closeTeamModal}>
                    <Text style={styles.cancelBtnText}>{t('settings.cancel')}</Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      {/* ═══════════════════════════════════════════════════════════════
          ADD PLAYER MODAL
      ═══════════════════════════════════════════════════════════════ */}
      <Modal
        visible={playerModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => {
          if (pickedPlayer) setPickedPlayer(null);
          else if (pickedTeamForPlayer) setPickedTeamForPlayer(null);
          else closePlayerModal();
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: insets.bottom }]}>
            <View style={styles.modalHeader}>
              {(pickedTeamForPlayer || pickedPlayer) ? (
                <TouchableOpacity
                  onPress={() => pickedPlayer ? setPickedPlayer(null) : setPickedTeamForPlayer(null)}
                  style={styles.backBtn}
                >
                  <Ionicons name="arrow-back" size={20} color={C.accentBlue} />
                  <Text style={styles.backBtnText}>
                    {pickedPlayer ? pickedTeamForPlayer?.abbreviation : t('ux.fav.teams')}
                  </Text>
                </TouchableOpacity>
              ) : <View style={{ width: 70 }} />}
              <Text style={styles.modalTitle}>
                {pickedPlayer
                  ? t('settings.configureAlert')
                  : pickedTeamForPlayer
                    ? t('ux.fav.roster', pickedTeamForPlayer.abbreviation)
                    : t('settings.selectTeam')}
              </Text>
              <TouchableOpacity onPress={closePlayerModal} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel={t('ux.a11y.close')}>
                <Ionicons name="close" size={22} color={C.textMuted} />
              </TouchableOpacity>
            </View>

            {!pickedTeamForPlayer && (
              <>
                {/* Search bar */}
                <View style={styles.searchBar}>
                  <Ionicons name="search" size={16} color={C.textMuted} />
                  <TextInput
                    style={styles.searchInput}
                    placeholder={t('ux.fav.searchPlayer')}
                    placeholderTextColor={C.textMuted}
                    value={pickerSearch}
                    onChangeText={setPickerSearch}
                    autoCorrect={false}
                    autoCapitalize="none"
                  />
                  {pickerSearch.length > 0 && (
                    <TouchableOpacity onPress={() => setPickerSearch('')} accessibilityRole="button" accessibilityLabel={t('ux.a11y.clearSearch')}>
                      <Ionicons name="close-circle" size={16} color={C.textMuted} />
                    </TouchableOpacity>
                  )}
                </View>

                {pickerSearch.length > 0 ? (
                  /* Player search results across all teams */
                  <FlatList
                    data={allTeams.flatMap(tm =>
                      tm.players
                        .filter(p => p.name.toLowerCase().includes(pickerSearch.toLowerCase()))
                        .map(p => ({ ...p, team: tm }))
                    )}
                    keyExtractor={item => `${item.team.id}-${item.id}`}
                    initialNumToRender={20} maxToRenderPerBatch={15} windowSize={5}
                    renderItem={({ item: p }) => {
                      const isFav = favPlayerIds.has(p.id);
                      return (
                        <TouchableOpacity style={styles.pickerRow} onPress={() => {
                          setPickedTeamForPlayer(p.team);
                          setPickedPlayer(p);
                        }}>
                          <BballTeamLogo team={p.team} logoMap={bbLogoMap} size={28} />
                          <View style={{ flex: 1 }}>
                            <Text style={styles.pickerRowText}>{p.name}</Text>
                            <Text style={styles.pickerRowSub}>
                              {isHebrew ? teamFullToHe(p.team.name) : p.team.name}
                              {p.jersey ? `  ·  #${p.jersey}` : ''}
                              {p.position ? `  ·  ${p.position}` : ''}
                            </Text>
                          </View>
                          <View style={styles.pickerRowRight}>
                            {isFav && <Text style={styles.savedBadge}>★</Text>}
                            <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
                          </View>
                        </TouchableOpacity>
                      );
                    }}
                    ItemSeparatorComponent={ListSeparator}
                    contentContainerStyle={{ paddingBottom: 24 }}
                  />
                ) : (
                  <>
                    {/* League pills */}
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pickerLeagueScroll} contentContainerStyle={styles.pickerLeaguePills}>
                      {LEAGUES.map(lg => (
                        <TouchableOpacity
                          key={lg.id}
                          style={[styles.pickerLeaguePill, pickerLeague === lg.id && styles.pickerLeaguePillActive]}
                          onPress={() => setPickerLeague(lg.id)}
                        >
                          <Text style={[styles.pickerLeaguePillText, pickerLeague === lg.id && styles.pickerLeaguePillTextActive]}>
                            {lg.label}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>

                    {/* Team list filtered by league */}
                    <FlatList
                      data={allTeams.filter(tm => tm.league === pickerLeague)}
                      keyExtractor={item => item.id}
                      initialNumToRender={15} maxToRenderPerBatch={10} windowSize={5}
                      renderItem={({ item: team }) => (
                        <TouchableOpacity style={styles.pickerRow} onPress={() => setPickedTeamForPlayer(team)}>
                          <BballTeamLogo team={team} logoMap={bbLogoMap} size={28} />
                          <Text style={styles.pickerRowText}>{isHebrew ? teamFullToHe(team.name) : team.name}</Text>
                          <View style={styles.pickerRowRight}>
                            <Text style={styles.pickerRowAbbr}>{t('settings.players', team.players.length)}</Text>
                            <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
                          </View>
                        </TouchableOpacity>
                      )}
                      ItemSeparatorComponent={ListSeparator}
                      contentContainerStyle={{ paddingBottom: 24 }}
                    />
                  </>
                )}
              </>
            )}

            {pickedTeamForPlayer && !pickedPlayer && (
              <FlatList
                data={pickedTeamForPlayer.players}
                keyExtractor={p => p.id}
                initialNumToRender={17} maxToRenderPerBatch={10} windowSize={3}
                renderItem={({ item: p }) => {
                  const isFav = favPlayerIds.has(p.id);
                  return (
                    <TouchableOpacity style={styles.pickerRow} onPress={() => setPickedPlayer(p)}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.pickerRowText}>{p.name}</Text>
                        <Text style={styles.pickerRowSub}>
                          {p.jersey ? `#${p.jersey}` : ''}{p.jersey && p.position ? '  ·  ' : ''}{p.position}
                        </Text>
                      </View>
                      <View style={styles.pickerRowRight}>
                        {isFav && <Text style={styles.savedBadge}>★</Text>}
                        <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
                      </View>
                    </TouchableOpacity>
                  );
                }}
                ItemSeparatorComponent={ListSeparator}
                contentContainerStyle={{ paddingBottom: 24 }}
              />
            )}

            {pickedPlayer && (
              <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
                <View style={styles.configArea}>
                  <Text style={styles.configTitle}>{pickedPlayer.name}</Text>
                  <Text style={styles.configSub}>
                    {pickedTeamForPlayer?.name}
                    {pickedPlayer.jersey ? `  ·  #${pickedPlayer.jersey}` : ''}
                    {pickedPlayer.position ? `  ·  ${pickedPlayer.position}` : ''}
                  </Text>
                  <Text style={[styles.configSub, { marginBottom: 16 }]}>
                    {t('settings.playerCondSub')}
                  </Text>

                  <View style={styles.condCard}>
                    <View style={styles.condCardHeader}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.condCardTitle}>{t('settings.totalPtsAlert')}</Text>
                        <Text style={styles.condCardSub}>{t('alarm.ptsGoalSub')}</Text>
                      </View>
                      <BasketballToggle value={newTotalPtsEnabled} onValueChange={setNewTotalPtsEnabled} />
                    </View>
                    {newTotalPtsEnabled && (
                      <>
                        <SliderField label={t('settings.ptsThreshold')} min={1} max={80} value={newTotalPts} onChange={setNewTotalPts} styles={styles} rowStyle={{ marginTop: 10 }} />
                      </>
                    )}
                  </View>

                  <View style={styles.condCard}>
                    <View style={styles.condCardHeader}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.condCardTitle}>{t('settings.earlyPtsAlert')}</Text>
                        <Text style={styles.condCardSub}>{t('alarm.earlyPtsSub')}</Text>
                      </View>
                      <BasketballToggle value={newHotStartEnabled} onValueChange={setNewHotStartEnabled} />
                    </View>
                    {newHotStartEnabled && (
                      <>
                        <SliderField label={t('settings.ptsThreshold')} min={1} max={80} value={newHotStartPts} onChange={setNewHotStartPts} styles={styles} rowStyle={{ marginTop: 10 }} />
                        <Text style={styles.inputLabel}>{t('settings.byEndOfQ')}</Text>
                        <QRow value={newHotStartQ} onChange={setNewHotStartQ} quarters={['1', '2', '3']} styles={styles} />
                      </>
                    )}
                  </View>

                  <View style={styles.condCard}>
                    <View style={styles.condCardHeader}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.condCardTitle}>{t('settings.tripleDouble')}</Text>
                        <Text style={styles.condCardSub}>{t('alarm.tripleDoubleSub')}</Text>
                      </View>
                      <BasketballToggle value={newTdWatch} onValueChange={setNewTdWatch} />
                    </View>
                  </View>

                  <View style={styles.condCard}>
                    <View style={styles.condCardHeader}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.condCardTitle}>{t('settings.broadcastOnly')}</Text>
                        <Text style={styles.condCardSub}>{t('settings.broadcastOnlySub')}</Text>
                      </View>
                      <BasketballToggle value={newPlayerBroadcastOnly} onValueChange={setNewPlayerBroadcastOnly} />
                    </View>
                  </View>

                  <View style={styles.alertTypeRow}>
                    {(['alarm', 'silent'] as const).map(type => (
                      <TouchableOpacity
                        key={type}
                        style={[styles.alertTypeBtn, newPlayerAlertType === type && styles.alertTypeBtnActive]}
                        onPress={() => setNewPlayerAlertType(type)}
                      >
                        <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                        <Text style={[styles.alertTypeText, newPlayerAlertType === type && styles.alertTypeTextActive]}>
                          {type === 'alarm' ? t('settings.alarm') : t('settings.silent')}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  {(newTotalPtsEnabled || newHotStartEnabled || newTdWatch) && (
                    <View style={styles.configSummary}>
                      <Ionicons name="information-circle-outline" size={14} color={C.textMuted} />
                      <Text style={styles.configSummaryText}>
                        {[
                          newTotalPtsEnabled && `${newTotalPts || 40}+ pts`,
                          newHotStartEnabled && `${newHotStartPts || 15} pts by Q${newHotStartQ}`,
                          newTdWatch         && t('active.tdWatch'),
                        ].filter(Boolean).join('  ·  ')}
                      </Text>
                    </View>
                  )}

                  <TouchableOpacity
                    style={[styles.confirmBtn, saving && styles.confirmBtnDisabled]}
                    onPress={confirmAddPlayer} disabled={saving}
                  >
                    <Text style={styles.confirmBtnText}>
                      {saving ? t('settings.saving') : t('settings.addPlayerBtn', pickedPlayer.name)}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.cancelBtn} onPress={closePlayerModal}>
                    <Text style={styles.cancelBtnText}>{t('settings.cancel')}</Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      {/* ── Add League Monitor Modal ──────────────────────────────────── */}
      <Modal
        visible={leaguePickerVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setLeaguePickerVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: insets.bottom }]}>
            <View style={styles.modalHeader}>
              <View style={{ width: 70 }} />
              <Text style={styles.modalTitle}>{t('ux.fav.addLeague')}</Text>
              <TouchableOpacity onPress={() => setLeaguePickerVisible(false)} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel={t('ux.a11y.close')}>
                <Ionicons name="close" size={22} color={C.textMuted} />
              </TouchableOpacity>
            </View>
            <Text style={[styles.sectionDesc, { paddingHorizontal: 16, paddingTop: 8 }]}>
              Pick a league — you&apos;ll receive alerts when any match in it crosses the drama threshold.
            </Text>
            <FlatList
              data={LeagueCatalog.footballLeagues().filter(
                lg => !soccerFavs?.competitions.some(c => c.competition_id === lg.id)
              )}
              keyExtractor={item => item.id}
              renderItem={({ item: lg }) => (
                <TouchableOpacity
                  style={styles.pickerRow}
                  onPress={async () => {
                    if (!userToken) return;
                    setLeaguePickerVisible(false);
                    await upsertFavCompetition({ userToken, competitionId: lg.id, dramaThreshold: 7.0 }).catch(() => {});
                    const favs = await getFavorites(userToken).catch(() => null);
                    if (favs) setSoccerFavs(favs);
                  }}
                >
                  <LeagueBadge leagueId={lg.id} size={32} />
                  <Text style={styles.pickerRowText}>{lg.label}</Text>
                  <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
                </TouchableOpacity>
              )}
              ItemSeparatorComponent={ListSeparator}
              contentContainerStyle={{ paddingBottom: 24 }}
            />
          </View>
        </View>
      </Modal>

      {/* ═══════════════════════════════════════════════════════════════
          ADD SOCCER TEAM MODAL
      ═══════════════════════════════════════════════════════════════ */}
      <Modal
        visible={soccerTeamModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => (pickedSoccerTeam ? setPickedSoccerTeam(null) : closeSoccerTeamModal())}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: insets.bottom }]}>
            <View style={styles.modalHeader}>
              {pickedSoccerTeam ? (
                <TouchableOpacity onPress={() => setPickedSoccerTeam(null)} style={styles.backBtn}>
                  <Ionicons name="arrow-back" size={20} color={C.accentBlue} />
                  <Text style={styles.backBtnText}>{t('ux.fav.teams')}</Text>
                </TouchableOpacity>
              ) : <View style={{ width: 70 }} />}
              <Text style={styles.modalTitle}>
                {pickedSoccerTeam ? pickedSoccerTeam.name : t('ux.fav.addSoccerTeam')}
              </Text>
              <TouchableOpacity onPress={closeSoccerTeamModal} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel={t('ux.a11y.close')}>
                <Ionicons name="close" size={22} color={C.textMuted} />
              </TouchableOpacity>
            </View>

            {!pickedSoccerTeam && (
              <>
                <View style={styles.searchBar}>
                  <Ionicons name="search" size={16} color={C.textMuted} />
                  <TextInput
                    style={styles.searchInput}
                    placeholder={t('ux.fav.searchTeam')}
                    placeholderTextColor={C.textMuted}
                    value={soccerTeamSearch}
                    onChangeText={setSoccerTeamSearch}
                    autoCorrect={false}
                    autoCapitalize="none"
                  />
                  {soccerTeamSearch.length > 0 && (
                    <TouchableOpacity onPress={() => setSoccerTeamSearch('')} accessibilityRole="button" accessibilityLabel={t('ux.a11y.clearSearch')}>
                      <Ionicons name="close-circle" size={16} color={C.textMuted} />
                    </TouchableOpacity>
                  )}
                </View>

                {soccerTeamSearch.length < 2 && (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pickerLeagueScroll} contentContainerStyle={styles.pickerLeaguePills}>
                    {LeagueCatalog.footballLeagues().map(lg => (
                      <TouchableOpacity
                        key={lg.id}
                        style={[styles.pickerLeaguePill, soccerPickerLeague === lg.id && styles.pickerLeaguePillActive]}
                        onPress={() => setSoccerPickerLeague(lg.id)}
                      >
                        <Text style={[styles.pickerLeaguePillText, soccerPickerLeague === lg.id && styles.pickerLeaguePillTextActive]}>
                          {lg.label}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                )}

                {soccerTeamSearch.length >= 2 ? (
                  soccerTeamSearching ? (
                    <ActivityIndicator style={{ marginTop: 20 }} color={C.accentBlue} />
                  ) : (
                    <FlatList
                      data={soccerTeamResults}
                      keyExtractor={item => item.id}
                      initialNumToRender={15} maxToRenderPerBatch={10} windowSize={5}
                      renderItem={({ item: team }) => {
                        const isFav = soccerFavs?.teams.some(t => t.team_id === team.id);
                        return (
                          <TouchableOpacity style={styles.pickerRow} onPress={() => setPickedSoccerTeam(team)}>
                            <SoccerTeamLogo teamId={team.id} teamIds={team.ids} name={team.name} crestMap={teamCrestMap} logo={team.logo} size={28} />
                            <View style={{ flex: 1 }}>
                              <Text style={styles.pickerRowText}>{team.name}</Text>
                              {team.league && <Text style={styles.pickerRowSub}>{LeagueCatalog.info(team.league).label}</Text>}
                            </View>
                            <View style={styles.pickerRowRight}>
                              {isFav && <Text style={styles.savedBadge}>★</Text>}
                              <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
                            </View>
                          </TouchableOpacity>
                        );
                      }}
                      ItemSeparatorComponent={ListSeparator}
                      contentContainerStyle={{ paddingBottom: 24 }}
                      ListEmptyComponent={<Text style={[styles.emptyHint, { padding: 16 }]}>{t('ux.noTeams')}</Text>}
                    />
                  )
                ) : leagueBrowseLoading ? (
                  <ActivityIndicator style={{ marginTop: 20 }} color={C.accentBlue} />
                ) : soccerPickerLeague === 'world_cup' ? (
                  /* ── World Cup: grouped by A-L, same as feed search ── */
                  <SectionList
                    sections={(() => {
                      const groups = new Map<string, typeof WC2026_TEAMS>();
                      for (const t of WC2026_TEAMS) {
                        if (!groups.has(t.group)) groups.set(t.group, []);
                        groups.get(t.group)!.push(t);
                      }
                      return [...groups.entries()].map(([g, teams]) => ({
                        title: `GROUP ${g}`,
                        data: teams.map(t => ({ id: t.id, name: t.name, logo: t.logo, sport: 'football' as const, league: 'world_cup', ids: undefined })),
                      }));
                    })()}
                    keyExtractor={item => item.id}
                    initialNumToRender={24} maxToRenderPerBatch={16} windowSize={5}
                    renderSectionHeader={({ section }) => (
                      <Text style={[styles.sectionTitle, { fontSize: 11, fontWeight: '700', letterSpacing: 0.6, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4, backgroundColor: C.bg }]}>{section.title}</Text>
                    )}
                    renderItem={({ item: team }) => {
                      const isFav = soccerFavs?.teams.some(t => t.team_id === team.id);
                      return (
                        <TouchableOpacity style={styles.pickerRow} onPress={() => setPickedSoccerTeam(team)}>
                          <SoccerTeamLogo teamId={team.id} teamIds={team.ids} name={team.name} crestMap={teamCrestMap} logo={team.logo} size={28} />
                          <Text style={styles.pickerRowText}>{team.name}</Text>
                          <View style={styles.pickerRowRight}>
                            {isFav && <Text style={styles.savedBadge}>★</Text>}
                            <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
                          </View>
                        </TouchableOpacity>
                      );
                    }}
                    ItemSeparatorComponent={ListSeparator}
                    contentContainerStyle={{ paddingBottom: 24 }}
                  />
                ) : (
                  /* ── Other leagues: flat list ── */
                  <FlatList
                    data={(() => { const c = soccerTeamCache.filter(tm => tm.league === soccerPickerLeague); return c.length > 0 ? c : leagueBrowseTeams; })()}
                    keyExtractor={item => item.id}
                    initialNumToRender={15} maxToRenderPerBatch={10} windowSize={5}
                    renderItem={({ item: team }) => {
                      const isFav = soccerFavs?.teams.some(t => t.team_id === team.id);
                      return (
                        <TouchableOpacity style={styles.pickerRow} onPress={() => setPickedSoccerTeam(team)}>
                          <SoccerTeamLogo teamId={team.id} teamIds={team.ids} name={team.name} crestMap={teamCrestMap} logo={team.logo} size={28} />
                          <Text style={styles.pickerRowText}>{team.name}</Text>
                          <View style={styles.pickerRowRight}>
                            {isFav && <Text style={styles.savedBadge}>★</Text>}
                            <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
                          </View>
                        </TouchableOpacity>
                      );
                    }}
                    ItemSeparatorComponent={ListSeparator}
                    contentContainerStyle={{ paddingBottom: 24 }}
                    ListEmptyComponent={<Text style={[styles.emptyHint, { padding: 16 }]}>{t('ux.noTeamsHint')}</Text>}
                  />
                )}
              </>
            )}

            {pickedSoccerTeam && (
              <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
                <View style={styles.configArea}>
                  <View style={styles.configTitleRow}>
                    <SoccerTeamLogo teamId={pickedSoccerTeam.id} teamIds={pickedSoccerTeam.ids} name={pickedSoccerTeam.name} crestMap={teamCrestMap} size={36} />
                    <Text style={styles.configTitle}>{pickedSoccerTeam.name}</Text>
                  </View>
                  <Text style={styles.configSub}>{t('ux.fav.configTeamSub')}</Text>

                  <SoccerCriteriaEditor
                    config={newSoccerConfig}
                    notifyAtKickoff={newSoccerNotifyKickoff}
                    onChangeConfig={setNewSoccerConfig}
                    onChangeNotifyAtKickoff={setNewSoccerNotifyKickoff}
                    colors={C}
                    t={t}
                  />

                  <View style={[styles.alertTypeRow, { marginTop: 8 }]}>
                    {(['alarm', 'silent'] as const).map(type => (
                      <TouchableOpacity
                        key={type}
                        style={[styles.alertTypeBtn, newSoccerAlertType === type && styles.alertTypeBtnActive]}
                        onPress={() => setNewSoccerAlertType(type)}
                      >
                        <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                        <Text style={[styles.alertTypeText, newSoccerAlertType === type && styles.alertTypeTextActive]}>
                          {type === 'alarm' ? t('settings.alarm') : t('settings.silent')}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  <TouchableOpacity
                    style={[styles.confirmBtn, { marginTop: 16 }, saving && styles.confirmBtnDisabled]}
                    onPress={confirmAddSoccerTeam} disabled={saving}
                  >
                    <Text style={styles.confirmBtnText}>
                      {saving ? t('settings.saving') : `Add ${pickedSoccerTeam.name}`}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.cancelBtn} onPress={closeSoccerTeamModal}>
                    <Text style={styles.cancelBtnText}>{t('settings.cancel')}</Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      {/* ═══════════════════════════════════════════════════════════════
          ADD SOCCER PLAYER MODAL
      ═══════════════════════════════════════════════════════════════ */}
      <Modal
        visible={soccerPlayerModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => {
          if (pickedSoccerPlayer) setPickedSoccerPlayer(null);
          else if (pickedWcTeam) setPickedWcTeam(null);
          else closeSoccerPlayerModal();
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: insets.bottom }]}>

            {/* Header — back button changes per step */}
            <View style={styles.modalHeader}>
              {(pickedSoccerPlayer || pickedWcTeam) ? (
                <TouchableOpacity
                  onPress={() => pickedSoccerPlayer ? setPickedSoccerPlayer(null) : setPickedWcTeam(null)}
                  style={styles.backBtn}
                >
                  <Ionicons name="arrow-back" size={20} color={C.accentBlue} />
                  <Text style={styles.backBtnText} numberOfLines={1}>
                    {pickedSoccerPlayer ? pickedWcTeam?.name ?? t('ux.fav.players') : t('ux.fav.teams')}
                  </Text>
                </TouchableOpacity>
              ) : <View style={{ width: 70 }} />}
              <Text style={styles.modalTitle} numberOfLines={1}>
                {pickedSoccerPlayer ? pickedSoccerPlayer.name : pickedWcTeam ? pickedWcTeam.name : t('ux.fav.addSoccerPlayer')}
              </Text>
              <TouchableOpacity onPress={closeSoccerPlayerModal} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel={t('ux.a11y.close')}>
                <Ionicons name="close" size={22} color={C.textMuted} />
              </TouchableOpacity>
            </View>

            {/* ── Step 1: WC team list ── */}
            {!pickedWcTeam && !pickedSoccerPlayer && (
              <>
                {/* Search bar */}
                <View style={styles.searchBar}>
                  <Ionicons name="search" size={16} color={C.textMuted} />
                  <TextInput
                    style={styles.searchInput}
                    placeholder={t('ux.fav.searchCountry')}
                    placeholderTextColor={C.textMuted}
                    value={soccerPlayerSearch}
                    onChangeText={setSoccerPlayerSearch}
                    autoCorrect={false}
                    autoCapitalize="none"
                  />
                  {soccerPlayerSearch.length > 0 && (
                    <TouchableOpacity onPress={() => setSoccerPlayerSearch('')} accessibilityRole="button" accessibilityLabel={t('ux.a11y.clearSearch')}>
                      <Ionicons name="close-circle" size={16} color={C.textMuted} />
                    </TouchableOpacity>
                  )}
                </View>

                <SectionList
                  sections={(() => {
                    const q = soccerPlayerSearch.toLowerCase();
                    const groups = new Map<string, WcTeam[]>();
                    for (const t of WC2026_TEAMS) {
                      if (q && !t.name.toLowerCase().includes(q)) continue;
                      if (!groups.has(t.group)) groups.set(t.group, []);
                      groups.get(t.group)!.push(t);
                    }
                    return [...groups.entries()].map(([g, teams]) => ({ title: `GROUP ${g}`, data: teams }));
                  })()}
                  keyExtractor={item => item.id}
                  initialNumToRender={12} maxToRenderPerBatch={8} windowSize={5}
                  renderSectionHeader={({ section }) => (
                    <Text style={[styles.sectionTitle, { fontSize: 10, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 2, backgroundColor: C.bg }]}>
                      {section.title}
                    </Text>
                  )}
                  renderItem={({ item: team }) => (
                    <TouchableOpacity style={styles.pickerRow} onPress={() => setPickedWcTeam(team)}>
                      <SoccerTeamLogo teamId={team.id} name={team.name} crestMap={teamCrestMap} logo={team.logo} size={28} />
                      <Text style={styles.pickerRowText}>{team.name}</Text>
                      <View style={styles.pickerRowRight}>
                        <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
                      </View>
                    </TouchableOpacity>
                  )}
                  ItemSeparatorComponent={ListSeparator}
                  contentContainerStyle={{ paddingBottom: 24 }}
                />
              </>
            )}

            {/* ── Step 2: Squad player list ── */}
            {pickedWcTeam && !pickedSoccerPlayer && (
              wcSquadLoading ? (
                <ActivityIndicator style={{ marginTop: 40 }} color={C.accentBlue} />
              ) : wcSquadPlayers.length === 0 ? (
                <View style={{ padding: 32, alignItems: 'center', gap: 8 }}>
                  <Ionicons name="people-outline" size={32} color={C.textMuted} />
                  <Text style={[styles.emptyHint, { textAlign: 'center' }]}>{t('ux.fav.noSquad')}</Text>
                </View>
              ) : (
                <FlatList
                  data={wcSquadPlayers}
                  keyExtractor={item => String(item.player_id)}
                  initialNumToRender={20} maxToRenderPerBatch={15} windowSize={5}
                  renderItem={({ item: player }) => {
                    const pid = String(player.player_id);
                    const isFav = soccerFavs?.players.some(p => p.player_id === pid);
                    return (
                      <TouchableOpacity
                        style={styles.pickerRow}
                        onPress={() => {
                          setPickedSoccerPlayer({
                            id: pid,
                            name: player.name,
                            sport: 'football',
                            team_id: pickedWcTeam.id,
                            team_name: pickedWcTeam.name,
                            position: player.position,
                          });
                        }}
                      >
                        <View style={[styles.playerInitialBadge, { backgroundColor: C.cardAlt }]}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: C.textMuted }}>
                            {player.jersey_number ?? '?'}
                          </Text>
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.pickerRowText}>{player.name}</Text>
                          {player.position && <Text style={styles.pickerRowSub}>{player.position}</Text>}
                        </View>
                        <View style={styles.pickerRowRight}>
                          {isFav && <Text style={styles.savedBadge}>★</Text>}
                          <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
                        </View>
                      </TouchableOpacity>
                    );
                  }}
                  ItemSeparatorComponent={ListSeparator}
                  contentContainerStyle={{ paddingBottom: 24 }}
                />
              )
            )}

            {/* ── Step 3: Alert config ── */}
            {pickedSoccerPlayer && (
              <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
                <View style={styles.configArea}>
                  <View style={[styles.playerInitialBadge, { width: 52, height: 52, borderRadius: 26, alignSelf: 'center', marginBottom: 12 }]}>
                    <Ionicons name="person" size={28} color={C.textMuted} />
                  </View>
                  <Text style={[styles.configTitle, { textAlign: 'center' }]}>{pickedSoccerPlayer.name}</Text>
                  <Text style={[styles.configSub, { textAlign: 'center', marginBottom: 24 }]}>
                    {[pickedSoccerPlayer.team_name, pickedSoccerPlayer.position].filter(Boolean).join('  ·  ')}
                  </Text>

                  <Text style={[styles.inputLabel, { marginBottom: 8 }]}>{t('soccer.alarm.modeHeader')}</Text>
                  <View style={styles.alertTypeRow}>
                    {(['alarm', 'silent'] as const).map(type => (
                      <TouchableOpacity
                        key={type}
                        style={[styles.alertTypeBtn, newSoccerPlayerAlertType === type && styles.alertTypeBtnActive]}
                        onPress={() => setNewSoccerPlayerAlertType(type)}
                      >
                        <Ionicons name={type === 'alarm' ? 'notifications-outline' : 'notifications-off-outline'} size={14} color={C.textMuted} />
                        <Text style={[styles.alertTypeText, newSoccerPlayerAlertType === type && styles.alertTypeTextActive]}>
                          {type === 'alarm' ? t('settings.alarm') : t('settings.silent')}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  <TouchableOpacity
                    style={[styles.confirmBtn, { marginTop: 20 }, saving && styles.confirmBtnDisabled]}
                    onPress={confirmAddSoccerPlayer} disabled={saving}
                  >
                    <Text style={styles.confirmBtnText}>
                      {saving ? t('settings.saving') : `Add ${pickedSoccerPlayer.name}`}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.cancelBtn} onPress={closeSoccerPlayerModal}>
                    <Text style={styles.cancelBtnText}>{t('settings.cancel')}</Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            )}

          </View>
        </View>
      </Modal>

      <ConfirmDialog request={dialog} onDismiss={() => setDialog(null)} />

    </SafeAreaView>
  );
}
