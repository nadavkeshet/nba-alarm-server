// A thin line under the screen header while the schedule can't be refreshed.
// The lists keep showing what was saved; without this line a live game's
// minute just stops moving and nothing says why.

import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLanguage } from '../context/LanguageContext';
import { useTheme } from '../context/ThemeContext';

export function OfflineStrip({ visible }: { visible: boolean }) {
  const { colors: C } = useTheme();
  const { t } = useLanguage();
  if (!visible) return null;
  return (
    <View
      style={[styles.strip, { backgroundColor: C.cardAlt, borderBottomColor: C.border }]}
      accessibilityLiveRegion="polite"
    >
      <Ionicons name="cloud-offline-outline" size={14} color={C.textMuted} />
      <Text style={[styles.text, { color: C.textMuted }]} numberOfLines={2}>{t('ux.offline.strip')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingHorizontal: 16, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth,
  },
  text: { fontSize: 12, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
});
