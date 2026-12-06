import { Ionicons } from '@expo/vector-icons';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { Tabs, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Dimensions, Easing as RNEasing, StyleSheet, TouchableOpacity, View } from 'react-native';
import Animated, {
  interpolateColor,
  useDerivedValue,
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withSequence,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { useReduceMotion } from '../../hooks/use-reduce-motion';

export const unstable_settings = { initialRouteName: 'feed' };

import { ErrorBoundary } from '../../components/error-boundary';
import { useTheme } from '../../context/ThemeContext';
import { useLanguage } from '../../context/LanguageContext';
import { DrawerProvider } from '../../components/drawer-menu';


type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

const SCREEN_WIDTH = Dimensions.get('window').width;
const TAB_BAR_H  = 68;
const TAB_BAR_MX = 12;   // marginHorizontal
const N_TABS     = 3;
const PILL_PAD   = 5;    // gap between indicator pill and tab bar edges
// One duration for the pill's slide and the screens' cross-fade, so the bar
// and the content move together.
const TAB_SWITCH_MS = 180;

const VISIBLE_TABS: Array<{
  name: string;
  focusedIcon: IoniconName;
  unfocusedIcon: IoniconName;
  labelKey: string;
}> = [
  { name: 'feed',   focusedIcon: 'star',      unfocusedIcon: 'star-outline',      labelKey: 'tab.feed'   },
  { name: 'sports', focusedIcon: 'apps',       unfocusedIcon: 'apps-outline',       labelKey: 'tab.sports' },
  { name: 'active', focusedIcon: 'bar-chart',  unfocusedIcon: 'bar-chart-outline',  labelKey: 'tab.active' },
];

// ── Per-icon bounce animation (scale + float) ──────────────────────────────

function TabIcon({ focused, children }: { focused: boolean; children: React.ReactNode }) {
  const scale     = useSharedValue(1);
  const translateY = useSharedValue(0);
  const mounted   = useRef(false);
  const reduceMotion = useReduceMotion();

  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    // The little bounce is decoration: skip it with reduced motion.
    if (focused && !reduceMotion) {
      scale.value      = withSequence(withTiming(1.15, { duration: 0 }), withSpring(1, { damping: 14, stiffness: 200 }));
      translateY.value = withSequence(withTiming(-3,  { duration: 0 }), withSpring(0, { damping: 14, stiffness: 200 }));
    }
  }, [focused, reduceMotion, scale, translateY]);

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }, { translateY: translateY.value }],
  }));

  return <Animated.View style={animStyle}>{children}</Animated.View>;
}

// ── Custom tab bar with sliding pill indicator ─────────────────────────────

const HIDDEN_ON_ROUTES = new Set(['favorites', 'settings']);

// Hide the tab bar on Alert Settings and Settings. It fades and slides down
// together with the screen's cross-fade (it used to vanish in one frame), and
// unmounts once out of sight, so its indicator state starts fresh when it
// returns. The bar lives in its own component so its hooks always run in the
// same order.
function CustomTabBar(props: BottomTabBarProps) {
  const currentRouteName = props.state.routes[props.state.index]?.name ?? '';
  const hidden = HIDDEN_ON_ROUTES.has(currentRouteName);
  const reduceMotion = useReduceMotion();
  const [mounted, setMounted] = useState(!hidden);
  if (!hidden && !mounted) setMounted(true);
  const shown = useSharedValue(hidden ? 0 : 1);

  useEffect(() => {
    const target = hidden ? 0 : 1;
    shown.value = reduceMotion
      ? target
      : withTiming(target, { duration: TAB_SWITCH_MS, easing: Easing.out(Easing.cubic) });
    if (!hidden) return;
    const id = setTimeout(() => setMounted(false), reduceMotion ? 0 : TAB_SWITCH_MS);
    return () => clearTimeout(id);
  }, [hidden, reduceMotion, shown]);

  const barStyle = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: (1 - shown.value) * 24 }],
  }));

  if (!mounted) return null;
  return (
    <Animated.View style={barStyle} pointerEvents={hidden ? 'none' : 'auto'}>
      <VisibleTabBar {...props} />
    </Animated.View>
  );
}

// One tab. Its outline and filled icons, and its label colour, cross-fade with
// the pill's position, so the colour arrives together with the pill instead of
// jumping on the first frame.
function TabButton({ tab, index, tabWidth, indicatorX, label, isCurrent, onPress }: {
  tab: (typeof VISIBLE_TABS)[number];
  index: number;
  tabWidth: number;
  indicatorX: SharedValue<number>;
  label: string;
  isCurrent: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const focused = useDerivedValue(() =>
    Math.max(0, 1 - Math.abs(indicatorX.value - index * tabWidth) / tabWidth)
  );
  const outlineStyle = useAnimatedStyle(() => ({ opacity: 1 - focused.value }));
  const filledStyle  = useAnimatedStyle(() => ({ opacity: focused.value }));
  const labelStyle   = useAnimatedStyle(() => ({
    color: interpolateColor(focused.value, [0, 1], [colors.textMuted, colors.orange]),
  }));
  return (
    <TouchableOpacity
      style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}
      onPress={onPress}
      activeOpacity={1}
    >
      <TabIcon focused={isCurrent}>
        <View>
          <Animated.View style={outlineStyle}>
            <Ionicons name={tab.unfocusedIcon} size={24} color={colors.textMuted} />
          </Animated.View>
          <Animated.View style={[StyleSheet.absoluteFill, filledStyle]}>
            <Ionicons name={tab.focusedIcon} size={24} color={colors.orange} />
          </Animated.View>
        </View>
      </TabIcon>
      {/* The bar has a fixed height, so cap how far the label grows with the system font. */}
      <Animated.Text
        style={[{ fontSize: 11, fontWeight: '600', marginTop: 2 }, labelStyle]}
        numberOfLines={1}
        maxFontSizeMultiplier={1.3}
      >
        {label}
      </Animated.Text>
    </TouchableOpacity>
  );
}

function VisibleTabBar({ state, navigation, insets }: BottomTabBarProps) {
  const { colors } = useTheme();
  const { t }      = useLanguage();

  const tabWidth = (SCREEN_WIDTH - TAB_BAR_MX * 2) / N_TABS;

  // Map route name → visible-tab index; fall back to last valid one
  const activeNameIdx = VISIBLE_TABS.findIndex(td => td.name === state.routes[state.index]?.name);
  const lastValidRef  = useRef(0);
  if (activeNameIdx >= 0) lastValidRef.current = activeNameIdx;
  const indicatorIdx  = lastValidRef.current;

  const indicatorX = useSharedValue(indicatorIdx * tabWidth);
  // Slide on the tap itself rather than a render later, and don't restart a
  // slide that is already heading to the same tab.
  const targetRef = useRef(indicatorIdx);
  const slideTo = useCallback((idx: number) => {
    if (targetRef.current === idx) return;
    targetRef.current = idx;
    indicatorX.value = withTiming(idx * tabWidth, { duration: TAB_SWITCH_MS, easing: Easing.out(Easing.cubic) });
  }, [indicatorX, tabWidth]);
  useEffect(() => { slideTo(indicatorIdx); }, [indicatorIdx, slideTo]);

  const indicatorStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: indicatorX.value }],
  }));

  return (
    <View style={{
      flexDirection: 'row',
      backgroundColor: colors.card,
      borderRadius: 28,
      marginHorizontal: TAB_BAR_MX,
      marginBottom: insets.bottom + 10,
      height: TAB_BAR_H,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.13,
      shadowRadius: 14,
      elevation: 10,
    }}>
      {/* Sliding background pill */}
      <Animated.View style={[{
        position: 'absolute',
        top: PILL_PAD,
        bottom: PILL_PAD,
        width: tabWidth - PILL_PAD * 2,
        left: PILL_PAD,
        backgroundColor: colors.bg,
        borderRadius: 22,
      }, indicatorStyle]} />

      {VISIBLE_TABS.map((tab, index) => {
        const route = state.routes.find(r => r.name === tab.name);
        if (!route) return null;
        const isCurrent = index === indicatorIdx;
        return (
          <TabButton
            key={tab.name}
            tab={tab}
            index={index}
            tabWidth={tabWidth}
            indicatorX={indicatorX}
            label={t(tab.labelKey)}
            isCurrent={isCurrent}
            onPress={() => {
              const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
              if (!isCurrent && !event.defaultPrevented) {
                slideTo(index);
                navigation.navigate(tab.name);
              }
            }}
          />
        );
      })}
    </View>
  );
}

// ── Layout ─────────────────────────────────────────────────────────────────

function TabLayoutInner() {
  const router = useRouter();
  const { colors, } = useTheme();
  // The first-launch welcome guide is in the root layout, before the
  // permissions screen.
  return (
    <DrawerProvider
      onOpenSettings={() => router.navigate('/settings' as any)}
      onOpenFavorites={() => router.navigate('/favorites' as any)}
      onNavigateFeed={() => router.navigate('/feed' as any)}
    >
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Tabs
        initialRouteName="feed"
        tabBar={props => <CustomTabBar {...props} />}
        screenOptions={{
          headerShown: false,
          // A short cross-fade between tabs, timed with the pill.
          animation: 'fade',
          transitionSpec: {
            animation: 'timing',
            config: { duration: TAB_SWITCH_MS, easing: RNEasing.out(RNEasing.cubic) },
          },
          // The app's own background behind the fading screens, so nothing
          // else can show through mid-fade.
          sceneStyle: { backgroundColor: colors.bg },
          tabBarStyle: { backgroundColor: 'transparent', borderTopWidth: 0, elevation: 0, shadowOpacity: 0 },
        }}
      >
        <Tabs.Screen name="feed"   />
        <Tabs.Screen name="sports" />
        <Tabs.Screen name="active" />

        {/* Hidden tabs — accessible via drawer / navigation */}
        <Tabs.Screen name="index"     options={{ href: null }} />
        <Tabs.Screen name="favorites" options={{ href: null }} />
        <Tabs.Screen name="settings"  options={{ href: null }} />
      </Tabs>
      </View>
    </DrawerProvider>
  );
}

export default function TabLayout() {
  return (
    // The theme and language providers are in the root layout.
    <ErrorBoundary>
      <TabLayoutInner />
    </ErrorBoundary>
  );
}
