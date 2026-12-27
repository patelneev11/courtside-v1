import { createContext, useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { Alert, ScreenContainer, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import { ArrowNavigationContext, RouteFocusContext } from "./RouteHeading";

type Extra = { name: string; render: (active: boolean, go: (tab: string) => void) => ReactNode };
export type FeedNavigation = { active: boolean; getScrollPosition: () => number; scrollTo: (y: number) => void };
export const FeedNavigationContext = createContext<FeedNavigation | undefined>(undefined);

export function AppShell({ header, book, play, feed, profile, justSetUp, initialTab = "Book", extra = [] }: {
  header: ReactNode; book: (seePlans: () => void) => ReactNode; feed?: ReactNode;
  play?: (active: boolean) => ReactNode; profile: (active: boolean) => ReactNode; justSetUp?: boolean; initialTab?: "Book" | "Feed"; extra?: Extra[];
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const hasFeed = feed !== undefined;
  const tabs = ["Book", ...(play ? ["Play"] : []), ...(hasFeed ? ["Feed"] : []), ...extra.map((item) => item.name), "Profile"];
  const [selectedTab, setTab] = useState<string>(hasFeed ? initialTab : "Book");
  const tab = tabs.includes(selectedTab) ? selectedTab : "Book";
  const [hasOpenedPlay, setHasOpenedPlay] = useState(false);
  const [hasOpenedFeed, setHasOpenedFeed] = useState(tab === "Feed");
  const [hasOpenedProfile, setHasOpenedProfile] = useState(false);
  const [openedExtra, setOpenedExtra] = useState<string[]>([]);
  const [skipFocused, setSkipFocused] = useState(false);
  const arrowed = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const position = useRef(0);
  const content = useRef<View>(null);
  const tabRefs = useRef<(View | null)[]>([]);
  const getScrollPosition = useCallback(() => position.current, []);
  const scrollTo = useCallback((y: number) => {
    position.current = y;
    scroll.current?.scrollTo({ y, animated: false });
  }, []);

  function selectTab(name: string, fromTablist = false) {
    arrowed.current = fromTablist;
    if (name === tab || !tabs.includes(name)) return;
    scrollTo(0);
    setTab(name);
    if (name === "Play") setHasOpenedPlay(true);
    if (name === "Feed") setHasOpenedFeed(true);
    if (name === "Profile") setHasOpenedProfile(true);
    if (extra.some((item) => item.name === name)) {
      setOpenedExtra((current) => current.includes(name) ? current : [...current, name]);
    }
  }

  function navigateTabs(event: KeyboardEvent, index: number) {
    const next = event.key === " " ? index : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
      : event.key === "ArrowRight" ? (index + 1) % tabs.length : -1;
    if (next < 0) return;
    event.preventDefault();
    selectTab(tabs[next], true);
    tabRefs.current[next]?.focus();
  }

  return (
    <ArrowNavigationContext.Provider value={arrowed}>
      <View style={{ flex: 1 }}>
        <ScrollView ref={scroll} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
          onScroll={(event) => { position.current = event.nativeEvent.contentOffset.y; }}
          scrollEventThrottle={16} contentContainerStyle={{ flexGrow: 1 }}>
          <ScreenContainer>
            <View style={{ gap: spacing.xl, width: "100%", maxWidth: tab === "Feed" ? (width >= 1024 ? 1120 : 640)
              : tab === "Play" && Platform.OS === "web" && width >= 768 ? 960 : 480, alignSelf: "center" }}>
              {Platform.OS === "web" && (
                <Pressable accessibilityRole="link" accessibilityLabel="Skip to content" onPress={() => content.current?.focus()}
                  onFocus={() => setSkipFocused(true)} onBlur={() => setSkipFocused(false)}
                  {...{ onKeyDown: (event: KeyboardEvent) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    content.current?.focus();
                  } }}
                  style={{ position: "absolute", top: 0, left: 0, zIndex: 1, opacity: skipFocused ? 1 : 0,
                    pointerEvents: skipFocused ? "auto" : "none", backgroundColor: theme.surface, paddingHorizontal: spacing.sm,
                    minWidth: minTouchTarget, minHeight: minTouchTarget, justifyContent: "center" }}>
                  <Text variant="label">Skip to content</Text>
                </Pressable>
              )}
              {header}
              <View ref={content} {...(Platform.OS === "web" ? { tabIndex: -1, role: "main" } : {})} style={{ gap: spacing.xl }}>
                {tab === "Book" && justSetUp && <Alert variant="success">You're set up.</Alert>}
                <RouteFocusContext.Provider value={tab === "Book"}>
                  <View style={{ display: tab === "Book" ? "flex" : "none" }}>{book(() => selectTab("Profile"))}</View>
                </RouteFocusContext.Provider>
                {hasOpenedPlay && play && <RouteFocusContext.Provider value={tab === "Play"}>
                  <View style={{ display: tab === "Play" ? "flex" : "none" }}>{play(tab === "Play")}</View>
                </RouteFocusContext.Provider>}
                {hasFeed && hasOpenedFeed && (
                  <RouteFocusContext.Provider value={tab === "Feed"}>
                    <View style={{ display: tab === "Feed" ? "flex" : "none" }}>
                      <FeedNavigationContext.Provider value={{ active: tab === "Feed", getScrollPosition, scrollTo }}>
                        {feed}
                      </FeedNavigationContext.Provider>
                    </View>
                  </RouteFocusContext.Provider>
                )}
                {extra.map((item) => openedExtra.includes(item.name) && (
                  <RouteFocusContext.Provider key={item.name} value={tab === item.name}>
                    <View style={{ display: tab === item.name ? "flex" : "none" }}>{item.render(tab === item.name, selectTab)}</View>
                  </RouteFocusContext.Provider>
                ))}
                {hasOpenedProfile && <RouteFocusContext.Provider value={tab === "Profile"}>
                  <View style={{ display: tab === "Profile" ? "flex" : "none" }}>{profile(tab === "Profile")}</View>
                </RouteFocusContext.Provider>}
              </View>
            </View>
          </ScreenContainer>
        </ScrollView>
        <View accessibilityRole="tablist" accessibilityLabel="Main navigation"
          style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, borderTopWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
          {tabs.map((name, index) => {
            const selected = tab === name;
            return (
              <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected }} aria-selected={selected}
                ref={(view) => { tabRefs.current[index] = view; }}
                {...(Platform.OS === "web" ? { tabIndex: selected ? 0 : -1, onKeyDown: (event: KeyboardEvent) => navigateTabs(event, index) } : {})}
                onPress={() => selectTab(name)}
                style={{ flexGrow: 1, flexShrink: 1, flexBasis: tabs.length > 5 ? "22%" : 0, minWidth: minTouchTarget, minHeight: minTouchTarget, alignItems: "center", justifyContent: "center",
                  padding: spacing.xs, borderTopWidth: spacing.xs, borderTopColor: selected ? theme.primary : "transparent" }}>
                <Text variant="label">{name}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </ArrowNavigationContext.Provider>
  );
}
