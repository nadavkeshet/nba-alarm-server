// A press target with Android's ripple, for rows and list items. The ripple
// draws over the content (so it shows on cards with their own background) and
// is clipped to the target's own rounded corners.

import React from 'react';
import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '../context/ThemeContext';

type TapProps = Omit<PressableProps, 'style'> & {
  style?: StyleProp<ViewStyle>;
  /** Ripple without bounds, for icon-only buttons. */
  borderless?: boolean;
};

export function Tap({ style, borderless = false, children, ...rest }: TapProps) {
  const { mode } = useTheme();
  return (
    <Pressable
      android_ripple={{
        color: mode === 'dark' ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.08)',
        borderless,
        foreground: !borderless,
      }}
      style={borderless ? style : [{ overflow: 'hidden' }, style]}
      accessibilityRole="button"
      {...rest}
    >
      {children}
    </Pressable>
  );
}
