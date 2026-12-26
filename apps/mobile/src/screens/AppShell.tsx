import { createContext, useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { Alert, ScreenContainer, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
const playerTabs = ["Book", "Feed", "Profile"] as const;
const otherTabs = ["Book", "Profile"] as const;
type Tab = (typeof playerTabs)[number];
export type FeedNavigation = { active: boolean; getScrollPosition: () => number; scrollTo: (y: number) => void };
export const FeedNavigationContext = createContext<FeedNavigation | undefined>(undefined);

export function AppShell({ header, book, feed, profile, justSetUp, initialTab = "Book" }: {
  header: ReactNode; book: (seePlans: () => void) => ReactNode; feed?: ReactNode;
  profile: ReactNode; justSetUp?: boolean; initialTab?: "Book" | "Feed";
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const hasFeed = feed !== undefined;
  const tabs = hasFeed ? playerTabs : otherTabs;
  const [selectedTab, setTab] = useState<Tab>(hasFeed ? initialTab : "Book");
  const tab = selectedTab === "Feed" && !hasFeed ? "Book" : selectedTab;
  const [hasOpenedFeed, setHasOpenedFeed] = useState(tab === "Feed");
  const [hasOpenedProfile, setHasOpenedProfile] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const position = useRef(0);
  const content = useRef<View>(null);
  const tabRefs = useRef<(View | null)[]>([]);
  const getScrollPosition = useCallback(() => position.current, []);
  const scrollTo = useCallback((y: number) => {
    position.current = y;
    scroll.current?.scrollTo({ y, animated: false });
  }, []);

  function selectTab(name: Tab) {
    if (name === tab || (name === "Feed" && !hasFeed)) return;
    scrollTo(0);
    setTab(name);
    if (name === "Feed") setHasOpenedFeed(true);
    if (name === "Profile") setHasOpenedProfile(true);
  }

  function navigateTabs(event: KeyboardEvent, index: number) {
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
      : event.key === "ArrowRight" ? (index + 1) % tabs.length : -1;
    if (next < 0) return;
    event.preventDefault();
    selectTab(tabs[next]);
    tabRefs.current[next]?.focus();
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView ref={scroll} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
        onScroll={(event) => { position.current = event.nativeEvent.contentOffset.y; }}
        scrollEventThrottle={16} contentContainerStyle={{ flexGrow: 1 }}>
        <ScreenContainer>
          <View style={{ gap: spacing.xl, width: "100%", maxWidth: tab === "Feed" ? (width >= 1024 ? 1120 : 640) : 480, alignSelf: "center" }}>
            {Platform.OS === "web" && (
              <Pressable accessibilityRole="link" onPress={() => content.current?.focus()}
                style={{ alignSelf: "flex-start", minWidth: minTouchTarget, minHeight: minTouchTarget, justifyContent: "center" }}>
                <Text variant="label">Skip to content</Text>
              </Pressable>
            )}
            {header}
            <View ref={content} {...(Platform.OS === "web" ? { tabIndex: -1 } : {})} style={{ gap: spacing.xl }}>
              {tab === "Book" && justSetUp && <Alert variant="success">You're set up.</Alert>}
              <View style={{ display: tab === "Book" ? "flex" : "none" }}>{book(() => selectTab("Profile"))}</View>
              {hasFeed && hasOpenedFeed && (
                <View style={{ display: tab === "Feed" ? "flex" : "none" }}>
                  <FeedNavigationContext.Provider value={{ active: tab === "Feed", getScrollPosition, scrollTo }}>
                    {feed}
                  </FeedNavigationContext.Provider>
                </View>
              )}
              {hasOpenedProfile && <View style={{ display: tab === "Profile" ? "flex" : "none" }}>{profile}</View>}
            </View>
          </View>
        </ScreenContainer>
      </ScrollView>
      <View accessibilityRole="tablist" accessibilityLabel="Main navigation"
        style={{ flexDirection: "row", gap: spacing.sm, borderTopWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
        {tabs.map((name, index) => {
          const selected = tab === name;
          return (
            <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected }} aria-selected={selected}
              ref={(view) => { tabRefs.current[index] = view; }}
              {...(Platform.OS === "web" ? { tabIndex: selected ? 0 : -1, onKeyDown: (event: KeyboardEvent) => navigateTabs(event, index) } : {})}
              onPress={() => selectTab(name)}
              style={{ flex: 1, minWidth: minTouchTarget, minHeight: minTouchTarget, alignItems: "center", justifyContent: "center",
                padding: spacing.xs, borderTopWidth: spacing.xs, borderTopColor: selected ? theme.primary : "transparent" }}>
              <Text variant="label">{name}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
