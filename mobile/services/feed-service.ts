// Schedule data for the Feed and Sports screens.
//
// The server's /feed endpoint returns every (league, day) in a date range in
// one response. Asking /games and /soccer/games once per league per day instead
// meant hundreds of requests per screen load (238 for 7 leagues over 34 days,
// ~29 s measured), queued 5 at a time by the phone's HTTP client.

import type { SoccerMatch } from '../types/soccer';
import { isLiveLike } from '../types/soccer';
import { localDateStr, todayStr } from '../utils/dates';
import { apiGet } from './api';

// ── Types ─────────────────────────────────────────────────────────────────────

/** One basketball game as the Feed and Sports lists show it. */
export interface BballGameRow {
  id: string;
  homeTeam: string;
  homeId?: string;
  homeLogo?: string;
  homeScore?: number;
  awayTeam: string;
  awayId?: string;
  awayLogo?: string;
  awayScore?: number;
  status: 'pre' | 'in' | 'post';
  displayClock?: string;
  period?: number;
  kickoff?: string;
  watchScore?: number;
}

/** The parts of a /games event (ESPN-shaped) that the lists read. */
interface RawCompetitor {
  homeAway?: string;
  score?: string | number | null;
  team?: { id?: string | number; abbreviation?: string; displayName?: string; logo?: string };
}

interface RawBballEvent {
  id: string;
  date?: string;
  status?: { type?: { state?: string }; displayClock?: string; period?: number };
  competitions?: { competitors?: RawCompetitor[] }[];
}

/** One (league, day) entry of a /feed response. `games` holds what /games
 *  returns for that league and day, `matches` what /soccer/games returns. */
export interface FeedItem {
  sport: 'basketball' | 'football';
  league: string;
  date: string; // YYYYMMDD
  games?: RawBballEvent[];
  matches?: SoccerMatch[];
}

// ── /feed ─────────────────────────────────────────────────────────────────────

// A cold range can take the server a while to assemble; a lost connection
// shouldn't leave the request hanging forever.
const FEED_TIMEOUT_MS = 45_000;

// ── Reachability ──────────────────────────────────────────────────────────────
// Whether the last /feed request came back with data. Feed and Sports keep
// showing the saved schedule when it doesn't, so they show a thin line saying
// so; otherwise a live game's minute just stops moving with no explanation.
let feedReachable = true;
const reachListeners = new Set<() => void>();

function setFeedReachable(value: boolean): void {
  if (value === feedReachable) return;
  feedReachable = value;
  reachListeners.forEach(listener => listener());
}

/** For useSyncExternalStore. */
export function subscribeFeedReachable(listener: () => void): () => void {
  reachListeners.add(listener);
  return () => { reachListeners.delete(listener); };
}

export function isFeedReachable(): boolean {
  return feedReachable;
}

function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Every game in the given leagues from `from` to `to` (YYYYMMDD, inclusive).
 * Days are calendar days in the device's time zone, as the screens group them.
 * Only (league, day) pairs that have games are returned.
 */
export async function fetchFeed(
  from: string,
  to: string,
  basketball: string[],
  football: string[],
): Promise<FeedItem[]> {
  if (basketball.length === 0 && football.length === 0) return [];
  const query = [
    `from=${from}`,
    `to=${to}`,
    `tz=${encodeURIComponent(deviceTimeZone())}`,
    basketball.length ? `basketball=${encodeURIComponent(basketball.join(','))}` : '',
    football.length ? `football=${encodeURIComponent(football.join(','))}` : '',
  ].filter(Boolean).join('&');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FEED_TIMEOUT_MS);
  try {
    const res = await apiGet(`/feed?${query}`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`/feed ${res.status}`);
    const data = (await res.json()) as { items?: FeedItem[] };
    setFeedReachable(true);
    return data.items ?? [];
  } catch (e) {
    setFeedReachable(false);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Splits a contiguous, oldest-first list of days into contiguous ranges, with
 * the days around today (yesterday to tomorrow) first, so a screen can show
 * what the user looks at before the rest of the schedule arrives.
 */
export function rangesTodayFirst(dates: string[]): string[][] {
  const shift = (days: number) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return localDateStr(d);
  };
  const yesterday = shift(-1);
  const tomorrow = shift(1);
  const near = dates.filter(d => d >= yesterday && d <= tomorrow);
  const before = dates.filter(d => d < yesterday);
  const after = dates.filter(d => d > tomorrow);
  return [near, before, after].filter(r => r.length > 0);
}

// ── Basketball rows ───────────────────────────────────────────────────────────

function toRow(ev: RawBballEvent): BballGameRow {
  const competitors = ev.competitions?.[0]?.competitors ?? [];
  const home = competitors.find(c => c.homeAway === 'home') ?? {};
  const away = competitors.find(c => c.homeAway === 'away') ?? {};
  const state = ev.status?.type?.state ?? 'pre';
  const isLive = state === 'in';
  const isFinal = state === 'post';
  const score = (c: RawCompetitor) =>
    (isLive || isFinal) && c.score != null ? parseInt(String(c.score), 10) : undefined;
  return {
    id: ev.id,
    homeTeam: home.team?.abbreviation ?? home.team?.displayName ?? '?',
    homeId: String(home.team?.id ?? ''),
    homeLogo: home.team?.logo || undefined,
    homeScore: score(home),
    awayTeam: away.team?.abbreviation ?? away.team?.displayName ?? '?',
    awayId: String(away.team?.id ?? ''),
    awayLogo: away.team?.logo || undefined,
    awayScore: score(away),
    status: isLive ? 'in' : isFinal ? 'post' : 'pre',
    displayClock: ev.status?.displayClock,
    period: ev.status?.period,
    kickoff: ev.date,
  };
}

/**
 * List rows for one league's day, de-duplicated: first by game id, then by team
 * pair (the same playoff game can come back twice). A live game beats a final
 * one, a final beats a scheduled one, and on a tie the earlier tip-off wins.
 */
export function bballRows(events: RawBballEvent[]): BballGameRow[] {
  const games = events.map(toRow);
  const byId = games.filter((g, i, a) => a.findIndex(x => x.id === g.id) === i);
  const rank = (g: BballGameRow) => (g.status === 'in' ? 2 : g.status === 'post' ? 1 : 0);
  const seen = new Map<string, BballGameRow>();
  for (const g of byId) {
    const key = [g.homeTeam, g.awayTeam].sort().join('|');
    const prev = seen.get(key);
    if (!prev) { seen.set(key, g); continue; }
    if (rank(g) > rank(prev) || (rank(g) === rank(prev) && (g.kickoff ?? '') < (prev.kickoff ?? ''))) {
      seen.set(key, g);
    }
  }
  return Array.from(seen.values());
}

// ── Watch scores ──────────────────────────────────────────────────────────────

// A finished game's score is final once computed, but the server computes some
// lazily, so today's day is asked again sooner than a past one.
const WATCH_TTL_TODAY_MS = 2 * 60_000;
const WATCH_TTL_PAST_MS = 30 * 60_000;
const _watchCache = new Map<string, { scores: Record<string, number>; at: number }>();

/** Watch scores for one league's day, keyed "HOME_AWAY" as the server sends them.
 *  On a network error, returns the last known scores (or none): the rows simply
 *  show no score badge until the next load. */
export async function getWatchScores(league: string, date: string): Promise<Record<string, number>> {
  const key = `${league}|${date}`;
  const hit = _watchCache.get(key);
  const ttl = date < todayStr() ? WATCH_TTL_PAST_MS : WATCH_TTL_TODAY_MS;
  if (hit && Date.now() - hit.at < ttl) return hit.scores;
  try {
    const res = await apiGet(`/watch-scores?date=${date}&league=${encodeURIComponent(league)}`);
    if (!res.ok) return hit?.scores ?? {};
    const data = (await res.json()) as { scores?: Record<string, { score?: number | null }> };
    const scores: Record<string, number> = {};
    for (const [k, v] of Object.entries(data.scores ?? {})) {
      if (v?.score != null) scores[k] = v.score;
    }
    _watchCache.set(key, { scores, at: Date.now() });
    return scores;
  } catch {
    return hit?.scores ?? {};
  }
}

/** The rows with their watch scores filled in. */
export function withWatchScores<T extends BballGameRow>(games: T[], scores: Record<string, number>): T[] {
  return games.map(g => {
    const s = scores[`${g.homeTeam}_${g.awayTeam}`];
    return s != null ? { ...g, watchScore: s } : g;
  });
}

/** Keeps the watch scores already on screen while fresh rows wait for theirs,
 *  so the badges don't blink off during a refresh. */
export function keepWatchScores<T extends BballGameRow>(games: T[], previous: readonly T[]): T[] {
  const known = new Map(previous.filter(g => g.watchScore != null).map(g => [g.id, g.watchScore]));
  return games.map(g => (g.watchScore == null && known.has(g.id) ? { ...g, watchScore: known.get(g.id) } : g));
}

// ── Live refresh ──────────────────────────────────────────────────────────────

const LIVE_WINDOW_BEFORE_MS = 5 * 60 * 1000;
const LIVE_WINDOW_AFTER_MS = 3 * 60 * 60 * 1000;

function nearKickoff(kickoff: string | null | undefined, now: number): boolean {
  if (!kickoff) return false;
  const t = new Date(kickoff).getTime();
  return now > t - LIVE_WINDOW_BEFORE_MS && now < t + LIVE_WINDOW_AFTER_MS;
}

/** A football match whose list row may change soon: live, of unknown state, or
 *  within 5 minutes before to 3 hours after kickoff (its status may lag). */
export function soccerNeedsLiveRefresh(m: SoccerMatch, now: number): boolean {
  return isLiveLike(m.status) || m.status === 'unknown' || nearKickoff(m.kickoff, now);
}

/** A basketball game whose list row may change soon: live, or not yet final
 *  within 5 minutes before to 3 hours after tip-off. */
export function bballNeedsLiveRefresh(g: BballGameRow, now: number): boolean {
  return g.status === 'in' || (g.status === 'pre' && nearKickoff(g.kickoff, now));
}

/** How often the lists re-check live days. The server keeps a live day fresh
 *  for 25 s, so polling faster would mostly return the same data. */
export const LIVE_REFRESH_MS = 30_000;

// ── Open game sheets ──────────────────────────────────────────────────────────

interface GroupsWithGames {
  leagueGroups: readonly { soccer: readonly SoccerMatch[]; basketball: readonly BballGameRow[] }[];
}

/** The latest list row for the match an open sheet shows (score, minute,
 *  status), which the live refresh keeps current; the row it opened with if
 *  the list no longer has it. */
export function latestSoccerMatch(groups: readonly GroupsWithGames[], match: SoccerMatch): SoccerMatch {
  for (const dg of groups) for (const lg of dg.leagueGroups) {
    const hit = lg.soccer.find(m => m.id === match.id);
    if (hit) return hit;
  }
  return match;
}

/** Same as latestSoccerMatch, for a basketball game. */
export function latestBballGame(groups: readonly GroupsWithGames[], game: BballGameRow): BballGameRow {
  for (const dg of groups) for (const lg of dg.leagueGroups) {
    const hit = lg.basketball.find(g => g.id === game.id);
    if (hit) return hit;
  }
  return game;
}
