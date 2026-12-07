import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { useReduceMotion } from '../hooks/use-reduce-motion';

// Grey placeholders in the app's colours, shown while a screen's first data
// loads, in the shape of what is coming, so the screen doesn't jump from a
// spinner to a full list.

// ─── Pulse ────────────────────────────────────────────────────────────────────

/** One slow fade loop, shared by everything inside it (still with reduced motion). */
function usePulse(): Animated.Value {
  const reduceMotion = useReduceMotion();
  const opacity = useRef(new Animated.Value(0.45)).current;
  useEffect(() => {
    if (reduceMotion) { opacity.setValue(0.65); return; }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.9,  duration: 750, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.45, duration: 750, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity, reduceMotion]);
  return opacity;
}

function Block({ style }: { style?: object }) {
  const { colors } = useTheme();
  return <View style={[styles.block, { backgroundColor: colors.border }, style]} />;
}

function SkeletonBlock({ style }: { style?: object }) {
  const opacity = usePulse();
  return (
    <Animated.View style={{ opacity }}>
      <Block style={style} />
    </Animated.View>
  );
}

// ─── Game card skeleton (matches GameCard dimensions) ─────────────────────────

export function SkeletonGameCard() {
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      {/* Header row */}
      <View style={styles.headerRow}>
        <SkeletonBlock style={styles.badge} />
        <SkeletonBlock style={styles.time} />
      </View>

      {/* Teams row */}
      <View style={styles.teamsRow}>
        <View style={styles.teamCol}>
          <SkeletonBlock style={styles.logo} />
          <SkeletonBlock style={styles.abbr} />
        </View>
        <SkeletonBlock style={styles.vs} />
        <View style={styles.teamCol}>
          <SkeletonBlock style={styles.logo} />
          <SkeletonBlock style={styles.abbr} />
        </View>
      </View>
    </View>
  );
}

// ─── Alarm card skeleton (matches alarmCard in active.tsx) ────────────────────

export function SkeletonAlarmCard() {
  const { colors } = useTheme();
  const opacity = usePulse();
  return (
    <Animated.View style={[styles.alarmCard, { borderColor: colors.border, opacity }]}>
      <Block style={styles.alarmPill} />
      <Block style={styles.alarmTitle} />
      <Block style={styles.alarmSub} />
    </Animated.View>
  );
}

// ─── Schedule skeleton (matches the Feed and Sports lists) ────────────────────

/** A date line and a few league boxes of match rows, as CompactMatchRow draws them. */
export function SkeletonMatchList({ sections = 2, rows = 4 }: { sections?: number; rows?: number }) {
  const { colors } = useTheme();
  const opacity = usePulse();
  return (
    <Animated.View style={{ opacity }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={styles.dateLine}>
        <Block style={styles.dateText} />
      </View>
      {Array.from({ length: sections }, (_, s) => (
        <View key={s} style={[styles.league, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.leagueHeader, { borderBottomColor: colors.border }]}>
            <Block style={styles.leagueLogo} />
            <Block style={styles.leagueName} />
          </View>
          {Array.from({ length: rows }, (_, r) => (
            <View key={r} style={[styles.matchRow, { borderBottomColor: colors.border }]}>
              <Block style={styles.status} />
              <View style={styles.matchBody}>
                <Block style={[styles.team, { width: r % 2 ? '52%' : '64%' }]} />
                <Block style={[styles.team, { width: r % 2 ? '60%' : '48%' }]} />
              </View>
              <Block style={styles.score} />
            </View>
          ))}
        </View>
      ))}
    </Animated.View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  block: { borderRadius: 6 },

  // Game card shell
  card: {
    borderRadius: 16,
    marginHorizontal: 16, marginBottom: 12,
    padding: 16, borderWidth: 1,
  },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 },
  badge:     { width: 72, height: 22, borderRadius: 6 },
  time:      { width: 48, height: 22, borderRadius: 6 },

  teamsRow: { flexDirection: 'row', alignItems: 'center' },
  teamCol:  { flex: 1, alignItems: 'center', gap: 10 },
  logo:     { width: 56, height: 56, borderRadius: 28 },
  abbr:     { width: 40, height: 14, borderRadius: 4 },
  vs:       { width: 24, height: 14, borderRadius: 4 },

  // Alarm card shell
  alarmCard: {
    paddingVertical: 12,
    borderTopWidth: 1,
    gap: 8,
  },
  alarmPill:  { width: 84, height: 20, borderRadius: 6 },
  alarmTitle: { width: '65%', height: 16, borderRadius: 4 },
  alarmSub:   { width: '45%', height: 12, borderRadius: 4 },

  // Schedule list (sizes follow feed.tsx and compact-match-row.tsx)
  dateLine:     { paddingHorizontal: 16, paddingVertical: 12 },
  dateText:     { width: 110, height: 12, borderRadius: 4 },
  league:       { marginHorizontal: 12, marginVertical: 6, borderRadius: 12, borderWidth: 1, overflow: 'hidden' },
  leagueHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth,
  },
  leagueLogo:   { width: 18, height: 18, borderRadius: 9 },
  leagueName:   { width: 120, height: 11, borderRadius: 4 },
  matchRow: {
    flexDirection: 'row', alignItems: 'center', minHeight: 56,
    paddingVertical: 8, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth,
  },
  status:    { width: 32, height: 10, borderRadius: 4, marginHorizontal: 8 },
  matchBody: { flex: 1, gap: 8, marginHorizontal: 8 },
  team:      { height: 11, borderRadius: 4 },
  score:     { width: 16, height: 26, borderRadius: 4 },
});
