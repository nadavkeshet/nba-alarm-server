import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useState } from 'react';
import { Appearance, Clipboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { LANG_KEY, THEME_KEY } from '../constants/storage-keys';
import { makeT, type Lang } from '../context/LanguageContext';
import { darkColors, lightColors, type ThemeMode } from '../context/ThemeContext';
import { signal } from '../utils/telemetry';

interface State { error: Error | null }

interface Prefs { mode: ThemeMode; lang: Lang }

// The boundary can sit above the theme and language providers (and one of
// them may be what failed), so read the saved choices straight from storage
// with the same defaults the providers use.
async function loadPrefs(): Promise<Prefs> {
  const fallbackMode: ThemeMode = Appearance.getColorScheme() === 'light' ? 'light' : 'dark';
  try {
    const [mode, lang] = await Promise.all([
      AsyncStorage.getItem(THEME_KEY),
      AsyncStorage.getItem(LANG_KEY),
    ]);
    return {
      mode: mode === 'light' || mode === 'dark' ? mode : fallbackMode,
      lang: lang === 'he' ? 'he' : 'en',
    };
  } catch {
    return { mode: fallbackMode, lang: 'en' };
  }
}

function CrashScreen({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const [prefs, setPrefs]   = useState<Prefs | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    void loadPrefs().then(p => { if (alive) setPrefs(p); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);

  const mode = prefs?.mode ?? (Appearance.getColorScheme() === 'light' ? 'light' : 'dark');
  const c = mode === 'dark' ? darkColors : lightColors;

  // Paint only the background until the saved language is known, so the text
  // doesn't flash in English first.
  if (!prefs) return <View style={[s.root, { backgroundColor: c.bg }]} />;

  const t = makeT(prefs.lang);
  const copyDetails = () => {
    Clipboard.setString(`${error.toString()}\n\n${error.stack ?? ''}`);
    setCopied(true);
  };

  return (
    <View style={[s.root, { backgroundColor: c.bg }]}>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      <View style={[s.iconWrap, { backgroundColor: c.orangeDim }]}>
        <Ionicons name="alert-circle-outline" size={44} color={c.orange} />
      </View>
      <Text style={[s.title, { color: c.textPrimary }]} accessibilityRole="header">
        {t('ux.crash.title')}
      </Text>
      <Text style={[s.body, { color: c.textMuted }]}>{t('ux.crash.body')}</Text>

      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        android_ripple={{ color: 'rgba(255,255,255,0.25)' }}
        style={[s.primary, { backgroundColor: c.orange }]}
      >
        <Text style={s.primaryText}>{t('ux.crash.retry')}</Text>
      </Pressable>

      <Pressable
        onPress={copyDetails}
        accessibilityRole="button"
        accessibilityLiveRegion="polite"
        android_ripple={{ color: c.orangeDim }}
        style={[s.secondary, { borderColor: c.border }]}
      >
        <Ionicons
          name={copied ? 'checkmark' : 'copy-outline'}
          size={16}
          color={copied ? c.liveGreen : c.textMuted}
        />
        <Text style={[s.secondaryText, { color: copied ? c.liveGreen : c.textMuted }]}>
          {copied ? t('ux.crash.copied') : t('ux.crash.copy')}
        </Text>
      </Pressable>
    </View>
  );
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack);
    // Only the error's type: the message can carry user data.
    signal('App.Crashed', { kind: error.name });
  }

  // Render the screens again. If the same fault is still there it simply comes
  // back here. Reloading the bundle is not an option: it leaves the native
  // alarm channel module in a bad state (see the OTA note in app/_layout.tsx).
  private retry = () => this.setState({ error: null });

  render() {
    if (this.state.error) {
      return <CrashScreen error={this.state.error} onRetry={this.retry} />;
    }
    return this.props.children;
  }
}

const s = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  iconWrap: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 28,
  },
  primary: {
    alignSelf: 'stretch',
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  primaryText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  secondary: {
    alignSelf: 'stretch',
    minHeight: 48,
    marginTop: 12,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    overflow: 'hidden',
  },
  secondaryText: {
    fontSize: 14,
    fontWeight: '600',
  },
});
