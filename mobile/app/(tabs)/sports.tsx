import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';

import { useTheme } from '../../context/ThemeContext';
import { useLanguage } from '../../context/LanguageContext';
import { TabHeader } from '../../components/tab-header';
import { SportFilterPills, SportFilter } from '../../components/sport-filter-pills';
import { CompactMatchRow } from '../../components/compact-match-row';
import { SkeletonMatchList } from '../../components/skeleton-card';
import { LeagueLogo } from '../../components/league-logo';
import { LeagueCatalog } from '../../services/league-catalog';
import {
  LIVE_REFRESH_MS,
  bballNeedsLiveRefresh,
  bballRows,
  fetchFeed,
  getWatchScores,
  isFeedReachable,
  rangesTodayFirst,
  soccerNeedsLiveRefresh,
  subscribeFeedReachable,
  keepWatchScores,
  latestBballGame,
  latestSoccerMatch,
  withWatchScores,
} from '../../services/feed-service';
import type { BballGameRow, FeedItem } from '../../services/feed-service';
import { RefreshBar } from '../../components/refresh-bar';
import {
  getFollowStore,
  followLeague,
  unfollowLeague,
  isLeagueFollowed,
} from '../../services/follow-service';
import type { FollowStore } from '../../services/follow-service';
import type { SoccerMatch } from '../../types/soccer';
import { isLiveLike, displayMinute, soccerMatchRoute } from '../../types/soccer';
import { MatchSummaryView } from '../../views/match-summary-view';
import { BasketballSummaryView } from '../../views/basketball-summary-view';
import { BasketballAlarmSheet } from '../../views/basketball-alarm-sheet';
import { SoccerAlarmSheet } from '../../views/soccer-alarm-sheet';
import { dateLabel, dateRange, localDateStr, todayStr } from '../../utils/dates';
import { useScrollToToday } from '../../hooks/use-scroll-to-today';
import { OfflineStrip } from '../../components/offline-strip';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SPORTS_CACHE_KEY } from '../../constants/storage-keys';

// ── Types ─────────────────────────────────────────────────────────────────────

type BasketballGame = BballGameRow;

interface LeagueGroup {
  leagueId: string;
  sport: 'basketball' | 'football';
  leagueLabel: string;
  soccer: SoccerMatch[];
  basketball: BasketballGame[];
  isStarred: boolean;
}

interface DateGroup {
  yyyymmdd: string;
  title: string;
  leagueGroups: LeagueGroup[];
}

// ── Main component ────────────────────────────────────────────────────────────

const DAYS_BACK_INITIAL = 1;
/** Pull-to-refresh keeps its spinner until the data is back, but no longer
 *  than this; past it the thin bar at the top carries on alone. */
const PULL_SPINNER_MAX_MS = 5000;
const DAYS_FORWARD      = 7;
const DAYS_BACK_LOAD    = 7;
const MAX_DAYS_BACK     = 30;

interface SportsCache { dateGroups: DateGroup[]; daysBack: number; savedAt: number; }

export default function SportsScreen() {
  const { colors } = useTheme();
  const { t } = useLanguage();

  const [sportFilter, setSportFilter]       = useState<SportFilter>('all');
  const [dateGroups, setDateGroups]         = useState<DateGroup[]>([]);
  const [loading, setLoading]               = useState(true);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [refreshing, setRefreshing]         = useState(false);
  const [bgRefreshing, setBgRefreshing]     = useState(false);
  const [daysBack, setDaysBack]             = useState(DAYS_BACK_INITIAL);

  const dateGroupsRef = useRef<DateGroup[]>([]);
  useEffect(() => { dateGroupsRef.current = dateGroups; }, [dateGroups]);
  const daysBackRef = useRef(DAYS_BACK_INITIAL);
  useEffect(() => { daysBackRef.current = daysBack; }, [daysBack]);
  const liveIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Each sport filter has its own date range — switching resets to the default window
  const handleFilterChange = useCallback((filter: SportFilter) => {
    setSportFilter(filter);
    setDaysBack(DAYS_BACK_INITIAL);
  }, []);

  // Slice dateGroups to only the dates within the current daysBack window
  const visibleGroups = useMemo(() => {
    const cutoff = localDateStr(new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000));
    return dateGroups.filter(g => g.yyyymmdd >= cutoff);
  }, [dateGroups, daysBack]);
  const [followStore, setFollowStore]       = useState<FollowStore>({ teams: {}, leagues: {} });
  const [selectedMatch, setSelectedMatch]           = useState<SoccerMatch | null>(null);
  const [selectedSoccerAlarm, setSelectedSoccerAlarm] = useState<SoccerMatch | null>(null);
  const [selectedBball, setSelectedBball]           = useState<{ game: BasketballGame; leagueId: string; yyyymmdd: string } | null>(null);
  const [selectedBballAlarm, setSelectedBballAlarm] = useState<{ game: BasketballGame; leagueId: string; yyyymmdd: string } | null>(null);

  // Re-read the follows on mount and on every focus, but keep the same object
  // when nothing changed: a fresh object re-rendered the whole list right in
  // the middle of the tab switch.
  const refreshFollowStore = useCallback(() => {
    getFollowStore()
      .then(next => setFollowStore(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next)))
      .catch(() => {});
  }, []);
  useEffect(() => { refreshFollowStore(); }, [refreshFollowStore]);
  useFocusEffect(refreshFollowStore);

  // Accumulated results across all parallel requests (mutable ref, avoids stale closure)
  const accRef      = useRef<Map<string, DateGroup>>(new Map());
  const runIdRef    = useRef(0);
  const loadInFlightRef = useRef(false); // a load is running: the live refresh waits its turn

  // persist=true → write AsyncStorage (final commit only, not intermediate flushes)
  const commitGroups = useCallback((runId: number, persist = true, back = DAYS_BACK_INITIAL) => {
    if (runId !== runIdRef.current) return;
    if (accRef.current.size === 0) return;
    const groups = Array.from(accRef.current.values())
      .map(g => ({
        ...g,
        leagueGroups: [...g.leagueGroups].sort((a, b) => a.leagueLabel.localeCompare(b.leagueLabel)),
      }))
      .sort((a, b) => a.yyyymmdd.localeCompare(b.yyyymmdd));
    setDateGroups(groups);
    setLoading(false);
    setBgRefreshing(false);
    if (persist) {
      AsyncStorage.setItem(
        SPORTS_CACHE_KEY,
        JSON.stringify({ dateGroups: groups, daysBack: back, savedAt: Date.now() } satisfies SportsCache)
      ).catch(() => {});
    }
  }, []);

  // Silent refresh: once the days around today arrive, show them over the list
  // already on screen and drop the bar. The final commit then replaces the
  // whole list, so days whose games went away still disappear.
  const commitPreview = useCallback((runId: number) => {
    if (runId !== runIdRef.current || accRef.current.size === 0) return;
    const merged = new Map(dateGroupsRef.current.map(dg => [dg.yyyymmdd, dg]));
    for (const [day, dg] of accRef.current) {
      merged.set(day, {
        ...dg,
        leagueGroups: [...dg.leagueGroups].sort((a, b) => a.leagueLabel.localeCompare(b.leagueLabel)),
      });
    }
    setDateGroups(Array.from(merged.values()).sort((a, b) => a.yyyymmdd.localeCompare(b.yyyymmdd)));
    setBgRefreshing(false);
  }, []);

  const upsertLeague = useCallback((yyyymmdd: string, group: LeagueGroup, runId: number) => {
    if (runId !== runIdRef.current) return;
    if (!accRef.current.has(yyyymmdd)) {
      accRef.current.set(yyyymmdd, {
        yyyymmdd,
        title: dateLabel(yyyymmdd, t),
        leagueGroups: [],
      });
    }
    const dateGroup = accRef.current.get(yyyymmdd)!;
    const idx = dateGroup.leagueGroups.findIndex(lg => lg.leagueId === group.leagueId);
    if (idx >= 0) {
      dateGroup.leagueGroups[idx] = group;
    } else {
      dateGroup.leagueGroups.push(group);
    }
    // Flush is driven by the interval in loadAllGames; no per-result update here.
  }, [t]);

  // `days`: refresh only these days (the live refresh), keeping the rest of the
  // list as is and without the refresh bar.
  const loadAllGames = useCallback(async (back: number, { silent = false, days }: { silent?: boolean; days?: string[] } = {}) => {
    const runId = ++runIdRef.current;
    loadInFlightRef.current = true;
    // A partial refresh starts from the list on screen; a full load rebuilds it.
    accRef.current = days
      ? new Map(dateGroupsRef.current.map(dg => [dg.yyyymmdd, { ...dg, leagueGroups: [...dg.leagueGroups] }]))
      : new Map();
    if (days) {
      // Partial refresh: no bar, no spinner.
    } else if (silent) {
      setBgRefreshing(true);
    } else {
      setLoading(true);
      setDateGroups([]);
    }

    const dates = days ?? dateRange(back, DAYS_FORWARD);
    const footballLeagues   = LeagueCatalog.footballLeagues();
    const basketballLeagues = LeagueCatalog.basketballLeagues();
    const footballLabel = new Map(footballLeagues.map(l => [l.id, l.label]));
    const bballLabel    = new Map(basketballLeagues.map(l => [l.id, l.label]));
    const watchJobs: Promise<void>[] = [];

    const applyItems = (items: FeedItem[]) => {
      for (const item of items) {
        if (item.sport === 'football') {
          const leagueLabel = footballLabel.get(item.league);
          const matches = item.matches ?? [];
          if (!leagueLabel || matches.length === 0) continue;
          const deduped = matches.filter((m, i, a) => a.findIndex(x => x.id === m.id) === i);
          upsertLeague(item.date, { leagueId: item.league, sport: 'football', leagueLabel, soccer: deduped, basketball: [], isStarred: false }, runId);
        } else if (item.sport === 'basketball') {
          const leagueLabel = bballLabel.get(item.league);
          const games = bballRows(item.games ?? []);
          if (!leagueLabel || games.length === 0) continue;
          const onScreen = accRef.current.get(item.date)?.leagueGroups
            .find(lg => lg.leagueId === item.league)?.basketball ?? [];
          const group: LeagueGroup = {
            leagueId: item.league, sport: 'basketball', leagueLabel, soccer: [], isStarred: false,
            basketball: keepWatchScores(games, onScreen),
          };
          upsertLeague(item.date, group, runId);
          if (games.some(g => g.status === 'post')) {
            watchJobs.push(getWatchScores(item.league, item.date).then(scores => {
              upsertLeague(item.date, { ...group, basketball: withWatchScores(group.basketball, scores) }, runId);
            }));
          }
        }
      }
    };

    const bbIds = basketballLeagues.map(l => l.id);
    const fbIds = footballLeagues.map(l => l.id);
    // One request per range, days around today first.
    const fetchRange = (range: string[]) =>
      fetchFeed(range[0], range[range.length - 1], bbIds, fbIds).then(applyItems);

    try {
      const [first, ...rest] = rangesTodayFirst(dates);
      if (first) {
        await fetchRange(first).catch(() => {});
        // Show the days around today right away: a fresh load commits them,
        // a silent one lays them over the list on screen (it rebuilds the
        // list from scratch, so a plain commit would hide the other days).
        // A partial refresh has no other ranges and commits just below.
        if (!days && !silent) commitGroups(runId, false);
        else if (!days) commitPreview(runId);
      }
      await Promise.allSettled(rest.map(fetchRange));
      await Promise.allSettled(watchJobs);
      commitGroups(runId, true, days ? daysBackRef.current : back);
    } finally {
      if (runId === runIdRef.current) loadInFlightRef.current = false;
    }
  }, [upsertLeague, commitGroups, commitPreview]);

  // Mount: restore cache instantly, then refresh silently in background
  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(SPORTS_CACHE_KEY);
        if (raw) {
          const parsed: SportsCache = JSON.parse(raw);
          // Only restore the default date window — old matches from a previous
          // Load Earlier session should not appear automatically on cold start.
          const cutoff = localDateStr(
            new Date(Date.now() - DAYS_BACK_INITIAL * 24 * 60 * 60 * 1000)
          );
          const defaultGroups = parsed.dateGroups
            .filter(g => g.yyyymmdd >= cutoff)
            .map(g => ({ ...g, title: dateLabel(g.yyyymmdd, t) }));
          if (defaultGroups.length > 0) {
            setDateGroups(defaultGroups);
            setLoading(false);
            loadAllGames(DAYS_BACK_INITIAL, { silent: true });
            return;
          }
        }
      } catch {}
      loadAllGames(DAYS_BACK_INITIAL, { silent: false });
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadEarlier = async () => {
    if (loadingEarlier || daysBack >= MAX_DAYS_BACK) return;
    const newBack = Math.min(daysBack + DAYS_BACK_LOAD, MAX_DAYS_BACK);
    setDaysBack(newBack);
    setLoadingEarlier(true);
    // silent=true: keep existing data visible while we fetch the expanded date range.
    // A single atomic commit replaces data at the end — no mid-flight flicker.
    await loadAllGames(newBack, { silent: true });
    setLoadingEarlier(false);
  };

  const onRefresh = async () => {
    setRefreshing(true);
    // The spinner stays until the load is done (it used to stop at once),
    // capped so a slow source can't hold it.
    await Promise.race([
      loadAllGames(daysBackRef.current, { silent: true }).catch(() => {}),
      new Promise(resolve => setTimeout(resolve, PULL_SPINNER_MAX_MS)),
    ]);
    setRefreshing(false);
  };

  // Live polling while the screen is focused: re-fetch only the days that hold
  // a live (or about-to-start) football or basketball game, without the bar.
  useFocusEffect(useCallback(() => {
    liveIntervalRef.current = setInterval(() => {
      if (loadInFlightRef.current) return;
      const now = Date.now();
      const liveDays = dateGroupsRef.current
        .filter(dg => dg.leagueGroups.some(lg =>
          lg.soccer.some(m => soccerNeedsLiveRefresh(m, now)) ||
          lg.basketball.some(g => bballNeedsLiveRefresh(g, now))
        ))
        .map(dg => dg.yyyymmdd);
      if (liveDays.length === 0) return;
      loadAllGames(daysBackRef.current, { silent: true, days: liveDays });
    }, LIVE_REFRESH_MS);
    return () => {
      if (liveIntervalRef.current) { clearInterval(liveIntervalRef.current); liveIntervalRef.current = null; }
    };
  }, [loadAllGames]));

  // Stable callbacks, so the memoised day, league and row components below
  // skip redrawing when something unrelated changes (opening a sheet, say).
  const toggleLeagueStar = useCallback(async (leagueId: string) => {
    // A light tick on every select / follow toggle, as elsewhere in the app.
    Haptics.selectionAsync().catch(() => {});
    const isStarred = isLeagueFollowed(followStore, leagueId);
    if (isStarred) {
      await unfollowLeague(leagueId);
    } else {
      const info = LeagueCatalog.info(leagueId);
      await followLeague({ id: leagueId, label: info.label, sport: info.sport });
    }
    const updated = await getFollowStore();
    setFollowStore(updated);
  }, [followStore]);
  const feedReachable = useSyncExternalStore(subscribeFeedReachable, isFeedReachable);
  // Open on today, not on the past days above it.
  const { scrollRef, onScrollBeginDrag, onAnchorLayout } = useScrollToToday();
  const today = todayStr();
  const anchorDay = visibleGroups.find(g => g.yyyymmdd >= today)?.yyyymmdd;

  const onSelectMatch = useCallback((m: SoccerMatch) => {
    if (soccerMatchRoute(m) === 'alarm') setSelectedSoccerAlarm(m);
    else setSelectedMatch(m);
  }, []);
  const onSelectBasketball = useCallback((game: BasketballGame, leagueId: string, yyyymmdd: string) => {
    if (game.status === 'pre') setSelectedBballAlarm({ game, leagueId, yyyymmdd });
    else setSelectedBball({ game, leagueId, yyyymmdd });
  }, []);

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]}>
      <TabHeader title={t('sports.title')} />

      {/* Sport filter pills */}
      <SportFilterPills value={sportFilter} onChange={handleFilterChange} />
      <OfflineStrip visible={!feedReachable} />
      <RefreshBar visible={bgRefreshing} />

      {/* Content */}
      {loading ? (
        <SkeletonMatchList sections={3} />
      ) : visibleGroups.length === 0 ? (
        <View style={styles.centered}>
          <Text style={[styles.emptyText, { color: colors.textMuted }]}>
            {t('sports.noGames')}
          </Text>
        </View>
      ) : (
        <ScrollView
          ref={scrollRef}
          onScrollBeginDrag={onScrollBeginDrag}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={colors.orange}
              colors={[colors.orange]}
            />
          }
        >
          {/* Load earlier button / loading banner */}
          {loadingEarlier ? (
            <View style={[styles.loadEarlierBtn, { borderColor: colors.border }]}>
              <ActivityIndicator size="small" color={colors.textMuted} />
              <Text style={[styles.loadEarlierText, { color: colors.textMuted, marginLeft: 8 }]}>
                {t('sports.loadingMore')}
              </Text>
            </View>
          ) : daysBack < MAX_DAYS_BACK ? (
            <TouchableOpacity
              style={[styles.loadEarlierBtn, { borderColor: colors.border }]}
              onPress={loadEarlier}
            >
              <Text style={[styles.loadEarlierText, { color: colors.accentBlue }]}>
                {t('sports.loadMore')}
              </Text>
            </TouchableOpacity>
          ) : null}

          {visibleGroups.map(dayGroup => (
            <View key={dayGroup.yyyymmdd} onLayout={dayGroup.yyyymmdd === anchorDay ? onAnchorLayout : undefined}>
              <DateSection
                group={dayGroup}
                sportFilter={sportFilter}
                starredLeagues={followStore}
                onToggleStar={toggleLeagueStar}
                onSelectMatch={onSelectMatch}
                onSelectBasketball={onSelectBasketball}
                colors={colors}
                t={t}
              />
            </View>
          ))}
          <View style={{ height: 32 }} />
        </ScrollView>
      )}

      {selectedMatch && (
        <MatchSummaryView
          match={latestSoccerMatch(dateGroups, selectedMatch)}
          visible={true}
          onClose={() => setSelectedMatch(null)}
          onSetAlarm={() => setSelectedSoccerAlarm(selectedMatch)}
        />
      )}

      {/* Alarm sheet stacks on top of summary — closing it returns to summary */}
      {selectedSoccerAlarm && (
        <SoccerAlarmSheet
          match={selectedSoccerAlarm}
          visible={true}
          onClose={() => setSelectedSoccerAlarm(null)}
        />
      )}

      {selectedBball && (
        <BasketballSummaryView
          game={latestBballGame(dateGroups, selectedBball.game)}
          leagueId={selectedBball.leagueId}
          yyyymmdd={selectedBball.yyyymmdd}
          visible={true}
          onClose={() => setSelectedBball(null)}
          onSetAlarm={() => setSelectedBballAlarm(selectedBball)}
        />
      )}

      {/* Alarm sheet stacks on top of summary — closing it returns to summary */}
      {selectedBballAlarm && (
        <BasketballAlarmSheet
          game={selectedBballAlarm.game}
          leagueId={selectedBballAlarm.leagueId}
          yyyymmdd={selectedBballAlarm.yyyymmdd}
          visible={true}
          onClose={() => setSelectedBballAlarm(null)}
        />
      )}
    </SafeAreaView>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

const NOOP = () => {};

const DateSection = React.memo(function DateSection({
  group,
  sportFilter,
  starredLeagues: followStoreParam,
  onToggleStar,
  onSelectMatch,
  onSelectBasketball,
  colors,
  t,
}: {
  group: DateGroup;
  sportFilter: SportFilter;
  starredLeagues: FollowStore;
  onToggleStar: (id: string) => void;
  onSelectMatch: (m: SoccerMatch) => void;
  onSelectBasketball: (game: BasketballGame, leagueId: string, yyyymmdd: string) => void;
  colors: ReturnType<typeof useTheme>['colors'];
  t: (k: string) => string;
}) {
  const filtered = group.leagueGroups.filter(lg => {
    if (sportFilter === 'all') return true;
    if (sportFilter === 'football') return lg.sport === 'football';
    return lg.sport === 'basketball';
  });
  if (filtered.length === 0) return null;

  return (
    <View>
      <View style={[styles.dateHeader, { borderBottomColor: colors.border }]}>
        <Text style={[styles.dateTitle, { color: colors.textPrimary }]}>{dateLabel(group.yyyymmdd, t)}</Text>
      </View>

      {filtered.map(lg => (
        <LeagueSection
          key={lg.leagueId}
          group={lg}
          yyyymmdd={group.yyyymmdd}
          isStarred={isLeagueFollowed(followStoreParam, lg.leagueId)}
          onToggleStar={lg.sport === 'football' ? onToggleStar : undefined}
          onSelectMatch={onSelectMatch}
          onSelectBasketball={onSelectBasketball}
          colors={colors}
        />
      ))}
    </View>
  );
});

const LeagueSection = React.memo(function LeagueSection({
  group,
  yyyymmdd,
  isStarred,
  onToggleStar,
  onSelectMatch,
  onSelectBasketball,
  colors,
}: {
  group: LeagueGroup;
  yyyymmdd: string;
  isStarred: boolean;
  onToggleStar?: (leagueId: string) => void;
  onSelectMatch: (m: SoccerMatch) => void;
  onSelectBasketball: (game: BasketballGame, leagueId: string, yyyymmdd: string) => void;
  colors: ReturnType<typeof useTheme>['colors'];
}) {
  const { t } = useLanguage();
  return (
    <View style={[styles.leagueSection, { backgroundColor: colors.card, borderColor: colors.border }]}>
      {/* League header */}
      <View style={[styles.leagueHeader, { borderBottomColor: colors.borderMuted }]}>
        <Text style={[styles.leagueLabel, { color: colors.textMuted }]} numberOfLines={1}>
          {group.sport === 'football' ? '⚽ ' : '🏀 '}{group.leagueLabel}
        </Text>
        {onToggleStar && (
          <TouchableOpacity
            onPress={() => onToggleStar(group.leagueId)}
            // A 16 pt star: 16 each side makes it a 48 pt target.
            hitSlop={16}
            accessibilityRole="button"
            accessibilityState={{ selected: isStarred }}
            accessibilityLabel={t(isStarred ? 'ux.a11y.unfollowLeague' : 'ux.a11y.followLeague', group.leagueLabel)}
          >
            <Ionicons
              name={isStarred ? 'star' : 'star-outline'}
              size={16}
              color={isStarred ? colors.gold : colors.textMuted}
            />
          </TouchableOpacity>
        )}
      </View>

      {/* Soccer rows */}
      {group.soccer.map(match => (
        <SoccerRow key={match.id} match={match} colors={colors} onSelect={onSelectMatch} />
      ))}

      {/* Basketball rows */}
      {group.basketball.map(game => (
        <BasketballRow
          key={game.id}
          game={game}
          leagueId={group.leagueId}
          yyyymmdd={yyyymmdd}
          onSelect={onSelectBasketball}
        />
      ))}
    </View>
  );
});

const SoccerRow = React.memo(function SoccerRow({
  match,
  colors,
  onSelect,
}: {
  match: SoccerMatch;
  colors: ReturnType<typeof useTheme>['colors'];
  onSelect: (m: SoccerMatch) => void;
}) {
  const onTap = useCallback(() => onSelect(match), [onSelect, match]);
  const live = isLiveLike(match.status);
  const finished = match.status === 'ft' || match.status === 'et' || match.status === 'pens';
  const statusLabel = displayMinute(match) || (match.kickoff
    ? new Date(match.kickoff).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '–');

  return (
    <CompactMatchRow
      statusLabel={statusLabel}
      isLive={live}
      isFinished={finished}
      watchScore={finished && match.watch_score != null ? match.watch_score : null}
      homeName={match.home.name}
      homeCrest={match.home.crest}
      homeScore={match.home.score}
      homePensScore={match.home.score_pens}
      awayName={match.away.name}
      awayCrest={match.away.crest}
      awayScore={match.away.score}
      awayPensScore={match.away.score_pens}
      hideBell
      hasAlarm={false}
      onBellTap={NOOP}
      onRowTap={onTap}
    />
  );
});

const BasketballRow = React.memo(function BasketballRow({
  game,
  leagueId,
  yyyymmdd,
  onSelect,
}: {
  game: BasketballGame;
  leagueId: string;
  yyyymmdd: string;
  onSelect: (game: BasketballGame, leagueId: string, yyyymmdd: string) => void;
}) {
  const onTap = useCallback(() => onSelect(game, leagueId, yyyymmdd), [onSelect, game, leagueId, yyyymmdd]);
  const { t } = useLanguage();
  const isLive = game.status === 'in';
  const isPost = game.status === 'post';
  let statusLabel = '';
  if (isLive && game.period && game.displayClock) {
    statusLabel = `Q${game.period} ${game.displayClock}`;
  } else if (isLive) {
    statusLabel = t('ux.row.live');
  } else if (isPost) {
    statusLabel = t('ux.row.final');
  } else if (game.kickoff) {
    statusLabel = new Date(game.kickoff).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  return (
    <CompactMatchRow
      statusLabel={statusLabel}
      isLive={isLive}
      isFinished={isPost}
      watchScore={isPost ? (game.watchScore ?? null) : null}
      homeName={game.homeTeam}
      homeCrest={game.homeLogo}
      homeScore={game.status !== 'pre' ? game.homeScore : null}
      awayName={game.awayTeam}
      awayCrest={game.awayLogo}
      awayScore={game.status !== 'pre' ? game.awayScore : null}
      hideBell
      hasAlarm={false}
      onBellTap={NOOP}
      onRowTap={onTap}
    />
  );
});

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { flex: 1 },

  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    fontSize: 14,
  },

  loadEarlierBtn: {
    margin: 12,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadEarlierText: {
    fontSize: 13,
    fontWeight: '600',
  },

  dateHeader: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  dateTitle: {
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },

  leagueSection: {
    marginHorizontal: 12,
    marginVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  leagueHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  leagueLabel: {
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    flex: 1,
  },
});
