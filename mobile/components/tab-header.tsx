// The header the three tab screens share: a row with the menu button (plus
// optional inline content, such as the Feed's search pill) and the large title
// under it. One component with the same row height on every tab, so the title
// and everything below it sit at the same place and don't jump when switching.
// The height is a minimum: with a large system font the row grows instead of
// cutting the text off.

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HamburgerButton } from './drawer-menu';
import { tabHeaderTitle } from '../constants/tokens';
import { useTheme } from '../context/ThemeContext';

/** Fits the Feed's search pill (about 38 px) with a few px around it. */
const ROW_HEIGHT = 48;

export function TabHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.header, { borderBottomColor: colors.border }]}>
      <View style={styles.row}>
        <HamburgerButton />
        {children}
      </View>
      <Text style={[styles.title, { color: colors.textPrimary }]} maxFontSizeMultiplier={1.5}>{title}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: ROW_HEIGHT, paddingHorizontal: 4, gap: 8 },
  title: { ...tabHeaderTitle, paddingHorizontal: 16, paddingBottom: 4 },
});
