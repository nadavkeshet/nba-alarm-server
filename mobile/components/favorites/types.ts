/** Shapes the Favorites screen works with (server settings, cached rosters). */
import type { Ionicons } from '@expo/vector-icons';
import type React from 'react';
import type { SoccerHistoricPref } from '../../types/soccer';

export interface GlobalRadar      { enabled: boolean; max_diff: number; start_quarter: number; alert_type: string; leagues?: string[] }
export interface FavTeam          { team_id: string; team_name: string; league?: string; max_diff: number; start_quarter: number; alert_type: string; broadcast_only: boolean; notify_at_start?: boolean; paused?: boolean }
export interface FavPlayerEntry {
  name:           string;
  league?:        string;
  total_pts:      number | null;
  early_pts_q:    number | null;
  early_pts:      number | null;
  td_watch:       boolean;
  alert_type:     string;
  broadcast_only: boolean;
  paused?:        boolean;
}
export interface HistoricalCats   { scoring_40_half: boolean; threes_11: boolean; quad_double_threat: boolean }
export interface AppSettings {
  GlobalGameRadar:  GlobalRadar;
  FavoriteTeams:    FavTeam[];
  FavoritePlayers:  Record<string, FavPlayerEntry>;
  HistoricalMode:   { enabled: boolean; alert_type: string; categories: HistoricalCats };
  soccer_historic?: SoccerHistoricPref;
}
export interface CachedPlayer { id: string; name: string; jersey: string; position: string }
export interface CachedTeam   { id: string; name: string; abbreviation: string; logo: string | null; players: CachedPlayer[]; league?: string }

export type FavTab = 'basketball' | 'football' | 'radar' | 'historical';
export type IoniconName = React.ComponentProps<typeof Ionicons>['name'];
