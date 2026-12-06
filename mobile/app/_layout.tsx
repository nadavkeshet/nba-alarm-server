import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import notifee, { EventType } from '@notifee/react-native';
import messaging from '@react-native-firebase/messaging';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ALARM_SOUND_KEY, CONFETTI_PENDING_KEY, FCM_TOKEN_KEY } from '../constants/storage-keys';
import * as Updates from 'expo-updates';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts } from 'expo-font';
import { Ionicons } from '@expo/vector-icons';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  Inter_800ExtraBold,
} from '@expo-google-fonts/inter';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, I18nManager, NativeModules, Platform, StyleSheet, View } from 'react-native';
import { apiGet, apiPostJson } from '../services/api';
import ConfettiCannon from 'react-native-confetti-cannon';
import 'react-native-reanimated';
import { triggerStop } from '../alarmSoundHandler';
import { PermissionsOnboarding } from '../components/permissions-onboarding';
import { WelcomeGuide } from '../components/welcome-guide';
import { useReduceMotion } from '../hooks/use-reduce-motion';
import { ErrorBoundary } from '../components/error-boundary';
import { ThemeProvider as AppThemeProvider, useTheme } from '../context/ThemeContext';
import { LanguageProvider, useLanguage } from '../context/LanguageContext';
import { initTelemetry, signal, signalSessionEnd } from '../utils/telemetry';

SplashScreen.preventAutoHideAsync().catch(() => {});

// Force LTR layout regardless of device locale (app content is always LTR)
I18nManager.allowRTL(false);
I18nManager.forceRTL(false);

// Warm up the server the instant the JS bundle evaluates — overlaps with React
// tree initialization so the server is ready before any actual data requests fire.
void apiGet('/health').catch(() => {});

export const unstable_settings = {
  anchor: '(tabs)',
};

const ONBOARDING_KEY = 'nba_onboarding_done';
const GUIDE_SEEN_KEY = 'guide_seen_v1';

// The app's theme and language live at the root, so everything (the tabs,
// the permissions screen, the status bar) reads the same choice, and the
// splash stays up until the saved choices are known.
export default function RootLayout() {
  return (
    <ErrorBoundary>
      <AppThemeProvider>
        <LanguageProvider>
          <RootLayoutInner />
        </LanguageProvider>
      </AppThemeProvider>
    </ErrorBoundary>
  );
}

function RootLayoutInner() {
  const { mode, colors, ready: themeReady } = useTheme();
  const { ready: langReady }  = useLanguage();
  const [confetti, setConfetti] = useState(false);
  const confettiTimer   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reduceMotion = useReduceMotion();
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  // Set when the permissions screen should follow the guide.
  const onboardingPending = useRef(false);

  // Ionicons loads with the text fonts, so the tab bar and header icons are
  // there on the first frame instead of popping in a moment later.
  const [fontsLoaded] = useFonts({
    ...Ionicons.font,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_800ExtraBold,
  });

  // useCallback so this can be referenced by effects that must come before the
  // conditional `return null` (Rules of Hooks: no hooks after early return).
  const fireConfetti = useCallback(() => {
    if (confettiTimer.current) clearTimeout(confettiTimer.current);
    setConfetti(true);
    confettiTimer.current = setTimeout(() => setConfetti(false), 3500);
  }, []);

  // Status bar, navigation and window colours follow the app's own theme
  // (Settings), not the phone's. Dialogs copy the status bar style from the
  // screen, so a phone in light mode with the app in dark mode showed dark
  // icons on a dark background.
  const navTheme = useMemo(() => {
    const base = mode === 'dark' ? DarkTheme : DefaultTheme;
    return { ...base, colors: { ...base.colors, background: colors.bg } };
  }, [mode, colors.bg]);
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(colors.bg).catch(() => {});
  }, [colors.bg]);

  // Reveal the UI once the fonts and the saved theme and language are ready,
  // so the first frame is already in the right colours and language.
  const appReady = fontsLoaded && themeReady && langReady;
  useEffect(() => {
    if (appReady) SplashScreen.hideAsync().catch(() => {});
  }, [appReady]);

  // Init TelemetryDeck + fire App.Launched on cold start
  useEffect(() => {
    messaging().getToken().then(token => {
      initTelemetry(token);
      signal('App.Launched');
    }).catch(() => {
      initTelemetry('anonymous');
      signal('App.Launched');
    });
  }, []);

  // Pre-fetch OTA updates on cold start so they apply on next launch
  useEffect(() => {
    if (__DEV__) return;
    (async () => {
      try {
        const update = await Updates.checkForUpdateAsync();
        if (update.isAvailable) {
          await Updates.fetchUpdateAsync();
          // Intentionally not calling reloadAsync() — applying immediately
          // would leave native modules (AlarmChannel) in an invalid state.
          // The update will be applied on the next cold start automatically.
        }
      } catch {}
    })();
  }, []);

  // First launch: the welcome guide, then (Android only) the permissions
  // screen. One after the other, so the system's notification prompt comes
  // after the guide has said what the app does (they used to open together).
  useEffect(() => {
    void Promise.all([
      AsyncStorage.getItem(GUIDE_SEEN_KEY),
      Platform.OS === 'android' ? AsyncStorage.getItem(ONBOARDING_KEY) : Promise.resolve('1'),
    ]).then(([guide, onboarding]) => {
      if (!guide) {
        onboardingPending.current = !onboarding;
        setShowGuide(true);
      } else if (!onboarding) {
        setShowOnboarding(true);
        signal('Onboarding.Shown');
      }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    // FCM token rotation — fires when the OS issues a new push token.
    const unsubTokenRefresh = messaging().onTokenRefresh(async (newToken) => {
      try {
        const oldToken = await AsyncStorage.getItem(FCM_TOKEN_KEY) ?? '';
        await apiPostJson('/register-token', {
          push_token:    newToken,
          sound_channel: 'classic_alarm',
          old_token:     oldToken,
        });
        await AsyncStorage.setItem(FCM_TOKEN_KEY, newToken);
      } catch {}
    });

    // Killed state: app launched by tapping a notification.
    notifee.getInitialNotification().then(initial => {
      if (initial?.notification?.data?.alert_type === 'alarm') {
        signal('Notification.Tapped');
        NativeModules.AlarmChannel?.stopAlarmSound();
        notifee.cancelAllNotifications().catch(() => {});
        fireConfetti();
      }
    });

    // Foreground + background state notification events (single handler — Notifee allows only one)
    const unsub = notifee.onForegroundEvent(async ({ type, detail }) => {
      if (type === EventType.PRESS && detail.notification?.data?.alert_type === 'alarm') {
        signal('Notification.Tapped');
        NativeModules.AlarmChannel?.stopAlarmSound();
        triggerStop();
        await notifee.cancelAllNotifications();
        fireConfetti();
        return;
      }
      if (type === EventType.DELIVERED && detail.notification?.data?.alert_type === 'alarm') {
        const savedSound = (await AsyncStorage.getItem(ALARM_SOUND_KEY).catch(() => null)) ?? 'classic_alarm';
        NativeModules.AlarmChannel?.startAlarmSound(savedSound);
        return;
      }
      if (type === EventType.ACTION_PRESS && detail.pressAction?.id === 'dismiss') {
        NativeModules.AlarmChannel?.stopAlarmSound();
        triggerStop();
        await notifee.cancelAllNotifications();
      }
    });

    // Background tap: onBackgroundEvent sets a flag → fire confetti when app opens
    // Also fires App.SessionEnded with duration on background/close.
    const appStateSub = AppState.addEventListener('change', async state => {
      if (state === 'active') {
        const pending = await AsyncStorage.getItem(CONFETTI_PENDING_KEY);
        if (pending) {
          await AsyncStorage.removeItem(CONFETTI_PENDING_KEY);
          fireConfetti();
        }
      } else if (state === 'background') {
        signalSessionEnd();
      }
    });

    return () => {
      unsubTokenRefresh();
      unsub();
      appStateSub.remove();
      if (confettiTimer.current) clearTimeout(confettiTimer.current);
    };
  }, [fireConfetti]);

  // All hooks above — safe to return early now
  if (!appReady) return null;

  const handleGuideClose = () => {
    setShowGuide(false);
    AsyncStorage.setItem(GUIDE_SEEN_KEY, '1').catch(() => {});
    if (onboardingPending.current) {
      onboardingPending.current = false;
      setShowOnboarding(true);
      signal('Onboarding.Shown');
    }
  };

  const handleOnboardingDone = async () => {
    signal('Onboarding.Finished');
    await AsyncStorage.setItem(ONBOARDING_KEY, '1');
    setShowOnboarding(false);
  };

  return (
    <ThemeProvider value={navTheme}>
      <WelcomeGuide visible={showGuide} onClose={handleGuideClose} />
      <PermissionsOnboarding visible={showOnboarding} onDone={handleOnboardingDone} />
      <Stack>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      </Stack>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />

      {/* Confetti overlay — rendered above all tabs, pointer-events none so it doesn't block UI */}
      {confetti && !reduceMotion && (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <ConfettiCannon
            count={90}
            origin={{ x: -10, y: 0 }}
            autoStart
            fadeOut
            fallSpeed={3200}
            explosionSpeed={280}
          />
        </View>
      )}
    </ThemeProvider>
  );
}
