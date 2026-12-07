/** Small presentational pieces of the Favorites screen. */
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import Slider from '@react-native-community/slider';
import React, { useEffect, useRef, useState } from 'react';
import { useTheme } from '../../context/ThemeContext';
import { useLanguage } from '../../context/LanguageContext';
import { Animated, Text, TouchableOpacity, View, type StyleProp, type ViewStyle } from 'react-native';
import { TeamBadge } from '../TeamBadge';
import { LeagueCatalog } from '../../services/league-catalog';
import type { CachedTeam, IoniconName } from './types';
import type { FavStyles } from './styles';

export const QRow = React.memo(function QRow({ value, onChange, quarters = ['1', '2', '3', '4', '5'], styles }: { value: string; onChange: (q: string) => void; quarters?: string[]; styles: FavStyles }) {
  const { t } = useLanguage();
  return (
    <View style={styles.quarterRow}>
      {quarters.map(q => (
        <TouchableOpacity
          key={q}
          style={[styles.qBtn, value === q && styles.qBtnActive]}
          onPress={() => onChange(q)}
        >
          <Text style={[styles.qBtnText, value === q && styles.qBtnTextActive]}>{q === '5' ? t('ux.q.last5Short') : `Q${q}`}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
});

/**
 * A label, its number and a slider. While the thumb moves, the number updates
 * here only; the screen gets the value when the finger lifts. Alert Settings
 * is one large screen, and redrawing all of it on every step made the thumb
 * lag behind the finger.
 */
export function SliderField({ label, value, onChange, min, max, step = 1, styles, rowStyle }: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  styles: FavStyles;
  rowStyle?: StyleProp<ViewStyle>;
}) {
  const { colors: C } = useTheme();
  const [live, setLive] = useState(value);
  const dragging = useRef(false);
  // Follow outside changes (a reset, a reload), but not mid-drag.
  useEffect(() => { if (!dragging.current) setLive(value); }, [value]);
  return (
    <>
      <View style={[styles.sliderRow, rowStyle]}>
        <Text style={styles.inputLabel}>{label}</Text>
        <Text style={styles.sliderValue}>{live}</Text>
      </View>
      <Slider
        style={styles.slider}
        minimumValue={min} maximumValue={max} step={step}
        value={value}
        onValueChange={v => { dragging.current = true; setLive(v); }}
        onSlidingComplete={v => { dragging.current = false; setLive(v); if (v !== value) onChange(v); }}
        minimumTrackTintColor={C.orange} maximumTrackTintColor={C.border} thumbTintColor={C.orange}
      />
    </>
  );
}

export function SoccerTeamLogo({
  teamId, teamIds, name, crestMap, logo, size = 32,
}: {
  teamId: string;
  teamIds?: string[];
  name: string;
  crestMap: Map<string, string>;
  logo?: string | null;
  size?: number;
}) {
  const crest = logo ?? crestMap.get(teamId) ?? teamIds?.map(id => crestMap.get(id)).find(Boolean);
  const initials = name
    .split(/\s+/)
    .filter(w => w.length > 0)
    .slice(0, 2)
    .map(w => w[0])
    .join('')
    .toUpperCase() || '?';
  if (crest) {
    return (
      <Image
        source={{ uri: crest }}
        style={{ width: size, height: size, borderRadius: size / 6, marginRight: 0 }}
        contentFit="contain"
      />
    );
  }
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#1a5c3a', alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#fff', fontSize: size * 0.38, fontWeight: '800', letterSpacing: -0.3 }}>{initials}</Text>
    </View>
  );
}

export function BballTeamLogo({ team, logoMap, size = 28 }: { team: CachedTeam | undefined | null; logoMap?: Record<string, string>; size?: number }) {
  const uri = (logoMap && team?.abbreviation && logoMap[team.abbreviation]) || team?.logo || undefined;
  return <TeamBadge abbreviation={team?.abbreviation ?? ''} size={size} uri={uri || undefined} />;
}

export function LeagueBadge({ leagueId, size = 32 }: { leagueId: string; size?: number }) {
  const info = LeagueCatalog.info(leagueId);
  const label = info.label.split(' ').map(w => w[0]).join('').slice(0, 3).toUpperCase();
  return (
    <View style={{ width: size, height: size, borderRadius: 8, backgroundColor: info.color, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#fff', fontSize: size * 0.32, fontWeight: '900', letterSpacing: -0.3 }}>{label}</Text>
    </View>
  );
}

export function FavPillButton({ tab, selected, onPress, C, styles }: {
  tab: { id: string; label: string; icon: IoniconName };
  selected: boolean;
  onPress: () => void;
  C: ReturnType<typeof useTheme>['colors'];
  styles: FavStyles;
}) {
  const scale = useRef(new Animated.Value(1)).current;

  const handlePress = () => {
    scale.setValue(1.25);
    Animated.spring(scale, { toValue: 1, tension: 200, friction: 5, useNativeDriver: true }).start();
    onPress();
  };

  return (
    <TouchableOpacity onPress={handlePress} activeOpacity={1}>
      <Animated.View style={[styles.favTabPill, selected && styles.favTabPillActive, { transform: [{ scale }] }]}>
        <Ionicons name={tab.icon} size={13} color={selected ? C.orange : C.textMuted} />
        <Text style={[styles.favTabPillText, selected && styles.favTabPillTextActive]}>{tab.label}</Text>
      </Animated.View>
    </TouchableOpacity>
  );
}
