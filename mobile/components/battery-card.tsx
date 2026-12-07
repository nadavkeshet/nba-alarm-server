// Whether Android may hold the app back in the background, and the card that
// tells the user so. With battery optimization on (Android's default, and what a
// reinstall resets to), alarm pushes can wait until the phone wakes up. The
// check re-runs whenever the app comes back to the front, so the card goes away
// as soon as the user allows unrestricted battery use in system settings.

import { Ionicons } from '@expo/vector-icons';
import notifee from '@notifee/react-native';
import * as IntentLauncher from 'expo-intent-launcher';
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useLanguage } from '../context/LanguageContext';
import { useTheme } from '../context/ThemeContext';

const APP_PACKAGE = 'com.nadav.nbaalarmapp';

/** true = Android may delay the app in the background; null = not known yet. */
export function useBatteryRestricted(): [boolean | null, () => void] {
  const [restricted, setRestricted] = useState<boolean | null>(null);
  const check = useCallback(() => {
    if (Platform.OS !== 'android') { setRestricted(false); return; }
    notifee.isBatteryOptimizationEnabled().then(setRestricted).catch(() => setRestricted(null));
  }, []);
  useEffect(() => {
    check();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') check(); });
    return () => sub.remove();
  }, [check]);
  return [restricted, check];
}

/** Opens Android's "let the app always run in the background?" prompt. */
export async function openBatterySettings(): Promise<void> {
  try {
    await IntentLauncher.startActivityAsync(
      'android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
      { data: `package:${APP_PACKAGE}` },
    );
  } catch {
    // Some phones block the direct prompt; the general list always opens.
    await notifee.openBatteryOptimizationSettings().catch(() => {});
  }
}

export function BatteryWarningCard() {
  const { colors: C } = useTheme();
  const { t } = useLanguage();
  const [restricted] = useBatteryRestricted();
  if (!restricted) return null;
  return (
    <View style={[styles.card, { backgroundColor: C.card, borderColor: 'rgba(240,165,0,0.45)' }]}>
      <View style={styles.row}>
        <Ionicons name="battery-dead-outline" size={22} color={C.gold} />
        <View style={styles.text}>
          <Text style={[styles.title, { color: C.textPrimary }]}>{t('ux.battery.title')}</Text>
          <Text style={[styles.body, { color: C.textMuted }]}>{t('ux.battery.body')}</Text>
        </View>
      </View>
      <TouchableOpacity
        style={[styles.button, { borderColor: 'rgba(240,165,0,0.5)' }]}
        onPress={() => { openBatterySettings().catch(() => {}); }}
        accessibilityRole="button"
      >
        <Text style={[styles.buttonText, { color: C.gold }]}>{t('ux.battery.button')}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 14, marginTop: 14, borderRadius: 16, borderWidth: 1, padding: 14, gap: 12 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  text: { flex: 1, gap: 3 },
  title: { fontSize: 14, fontWeight: '800' },
  body: { fontSize: 12, lineHeight: 17 },
  button: {
    minHeight: 44, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(240,165,0,0.10)',
  },
  buttonText: { fontSize: 13, fontWeight: '800' },
});
