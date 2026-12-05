import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useColorScheme } from 'react-native';
import { THEME_KEY } from '../constants/storage-keys';

export type ThemeMode = 'dark' | 'light';

const NO_SPOILER_KEY = 'nba_no_spoiler';

export const darkColors = {
  bg:          '#0B1623',
  card:        '#0d1f35',
  cardAlt:     '#111d2e',
  border:      '#1a3451',
  borderMuted: '#1e2a3d',
  blue:        '#1d428a',
  red:         '#c9082a',
  textPrimary: '#e6edf3',
  textMuted:   '#6b8aad',
  liveGreen:   '#3fb950',
  accentBlue:  '#4d8cf5',
  gold:        '#f0a500',
  orange:      '#FF6B00',
  orangeDim:   'rgba(255,107,0,0.15)',
};

export const lightColors = {
  bg:          '#F5F6F9',
  card:        '#FFFFFF',
  cardAlt:     '#F2F3F5',
  border:      '#E0E3E8',
  borderMuted: '#E5E7EA',
  blue:        '#1d428a',
  red:         '#C9082A',
  textPrimary: '#1C1F26',
  textMuted:   '#6B7687',
  liveGreen:   '#3FB950',
  accentBlue:  '#4D8CF5',
  gold:        '#F0A500',
  orange:      '#FF6B00',
  orangeDim:   'rgba(255,107,0,0.15)',
};

export type AppColors = typeof darkColors;

interface ThemeContextValue {
  mode:            ThemeMode;
  colors:          AppColors;
  toggleTheme:     () => void;
  noSpoiler:       boolean;
  toggleNoSpoiler: () => void;
  /** False until the saved choices are read, so the app can keep the splash up. */
  ready:           boolean;
}

const ThemeContext = createContext<ThemeContextValue>({
  mode:            'dark',
  colors:          darkColors,
  toggleTheme:     () => {},
  noSpoiler:       false,
  toggleNoSpoiler: () => {},
  ready:           true,
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const systemScheme = useColorScheme();
  const [mode, setMode]           = useState<ThemeMode>(systemScheme === 'light' ? 'light' : 'dark');
  const [noSpoiler, setNoSpoiler] = useState(false);
  const [ready, setReady]         = useState(false);

  useEffect(() => {
    void Promise.allSettled([
      AsyncStorage.getItem(THEME_KEY).then(val => {
        if (val === 'light' || val === 'dark') setMode(val);
      }),
      AsyncStorage.getItem(NO_SPOILER_KEY).then(val => {
        setNoSpoiler(val === '1');
      }),
    ]).then(() => setReady(true));
  }, []);

  const toggleTheme = useCallback(() => {
    setMode(prev => {
      const next = prev === 'dark' ? 'light' : 'dark';
      AsyncStorage.setItem(THEME_KEY, next);
      return next;
    });
  }, []);

  const toggleNoSpoiler = useCallback(() => {
    setNoSpoiler(prev => {
      const next = !prev;
      AsyncStorage.setItem(NO_SPOILER_KEY, next ? '1' : '0');
      return next;
    });
  }, []);

  // Memoized: the provider sits at the root, and a new object on every root
  // render would re-render every screen that reads the theme.
  const value = useMemo(
    () => ({ mode, colors: mode === 'dark' ? darkColors : lightColors, toggleTheme, noSpoiler, toggleNoSpoiler, ready }),
    [mode, toggleTheme, noSpoiler, toggleNoSpoiler, ready],
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
