import { useCallback, useRef } from 'react';
import type { LayoutChangeEvent, ScrollView } from 'react-native';

/**
 * Opens a day-by-day list on today instead of on the earlier days above it.
 * Put onAnchorLayout on the wrapper of the first day from today on. The list
 * follows that day while earlier days stream in above it, and stops as soon
 * as the user scrolls by hand.
 */
export function useScrollToToday() {
  const scrollRef = useRef<ScrollView>(null);
  const userScrolled = useRef(false);
  const onScrollBeginDrag = useCallback(() => { userScrolled.current = true; }, []);
  const onAnchorLayout = useCallback((e: LayoutChangeEvent) => {
    if (userScrolled.current) return;
    scrollRef.current?.scrollTo({ y: e.nativeEvent.layout.y, animated: false });
  }, []);
  return { scrollRef, onScrollBeginDrag, onAnchorLayout };
}
