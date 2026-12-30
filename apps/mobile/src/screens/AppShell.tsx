import { createContext, useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Animated, Platform, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { Alert, Icon, useTheme } from "@courtside/ui/native";
import { minTouchTarget, motion, radii, spacing, type IconName } from "@courtside/ui/tokens";
import { appWash, inter } from "../design/brand";
import { isDark, useCardStyle, useGlassBar } from "../design/glass";
import { useReducedMotion } from "../design/motion";
import { ArrowNavigationContext, RouteFocusContext, RouteHeading } from "./RouteHeading";

type Extra = { name: string; render: (active: boolean, go: (tab: string) => void) => ReactNode };

export type FeedNavigation = { active: boolean; getScrollPosition: () => number; scrollTo: (y: number) => void };
export const FeedNavigationContext = createContext<FeedNavigation | undefined>(undefined);

const icons: Record<string, IconName> = {
  Home: "court", Book: "calendar", Play: "tennisBall", Courts: "mapPin", More: "plus", Challenges: "trophy", "AI Coach": "sparkles",
  Schedule: "users", Earnings: "tennisBall", Profile: "user",
};
const order = ["Home", "Book", "Play", "Courts", "Schedule", "Earnings", "Challenges", "AI Coach", "Profile"];

export function AppShell({ header, book, challenge, profile, justSetUp, initialTab = "Home", request, extra = [] }: {
  header: ReactNode; book: (seePlans: () => void) => ReactNode; challenge?: (active: boolean) => ReactNode;
  profile: (active: boolean) => ReactNode; justSetUp?: boolean; initialTab?: string; request?: { tab: string; id: number }; extra?: Extra[];
}) {
  const theme = useTheme();
  const glassBar = useGlassBar();
  const card = useCardStyle();
  const { width } = useWindowDimensions();
  const [barHeight, setBarHeight] = useState(0);
  const available = ["Book", ...(challenge ? ["Challenges"] : []), ...extra.map((item) => item.name), "Profile"];
  const destinations = order.filter((name) => available.includes(name));
  // Five items at most on phones; the rest sit behind More.
  const more = destinations.length > 5 ? destinations.slice(4) : [];
  const tabs = more.length ? [...destinations.slice(0, 4), "More"] : destinations;
  const exists = (name: string) => destinations.includes(name) || tabs.includes(name);
  const first = exists(initialTab) ? initialTab : "Book";
  const [selectedTab, setTab] = useState<string>(first);
  const tab = exists(selectedTab) ? selectedTab : "Book";
  const current = more.includes(tab) ? "More" : tab;
  const [opened, setOpened] = useState<string[]>([first]);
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
    if (name === tab || !exists(name)) return;
    scrollTo(0);
    setTab(name);
    setOpened((current) => current.includes(name) ? current : [...current, name]);
  }

  const still = useReducedMotion();
  const [barWidth, setBarWidth] = useState(0);
  const slide = useRef(new Animated.Value(0)).current;
  const selectedIndex = Math.max(0, tabs.indexOf(current));
  const wash = appWash(isDark(theme.background) ? "dark" : "light");
  useEffect(() => {
    if (still) {
      slide.setValue(selectedIndex);
      return;
    }
    const animation = Animated.spring(slide, {
      ...motion.spring.gentle, toValue: selectedIndex, overshootClamping: true, useNativeDriver: Platform.OS !== "web",
    });
    animation.start();
    return () => animation.stop();
  }, [selectedIndex, still, slide]);

  useEffect(() => {
    if (request) selectTab(request.tab);
  }, [request?.id]);

  const panel = (name: string, children: () => ReactNode) => opened.includes(name) && (
    <RouteFocusContext.Provider key={name} value={tab === name}>
      <View style={{ display: tab === name ? "flex" : "none" }}>{children()}</View>
    </RouteFocusContext.Provider>
  );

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
      <View style={[{ flex: 1 }, wash]}>
        <ScrollView ref={scroll} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
          onScroll={(event) => { position.current = event.nativeEvent.contentOffset.y; }}
          style={Platform.OS === "web" ? { scrollPaddingBottom: barHeight } as object : undefined}
          scrollEventThrottle={16} contentContainerStyle={{ flexGrow: 1, paddingBottom: barHeight }}>
          <View style={{ padding: spacing.lg }}>
            <View style={{ gap: spacing.xl, width: "100%", maxWidth: tab === "Challenges" ? (width >= 1024 ? 1120 : 640) : 480, alignSelf: "center" }}>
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
                  <Text style={[inter(600), { color: theme.text }]}>Skip to content</Text>
                </Pressable>
              )}
              {header}
              <View ref={content} {...(Platform.OS === "web" ? { tabIndex: -1, role: "main" } : {})} style={{ gap: spacing.xl }}>
                {tab === first && justSetUp && <Alert variant="success">You're set up.</Alert>}
                {panel("Book", () => book(() => selectTab("Profile")))}
                {challenge && opened.includes("Challenges") && (
                  <RouteFocusContext.Provider value={tab === "Challenges"}>
                    <View style={{ display: tab === "Challenges" ? "flex" : "none" }}>
                      <FeedNavigationContext.Provider value={{ active: tab === "Challenges", getScrollPosition, scrollTo }}>
                        {challenge(tab === "Challenges")}
                      </FeedNavigationContext.Provider>
                    </View>
                  </RouteFocusContext.Provider>
                )}
                {!!more.length && panel("More", () => <View style={{ gap: spacing.sm }}>
                  <RouteHeading>More</RouteHeading>
                  {more.map((name) => <Pressable key={name} accessibilityRole="button" accessibilityLabel={name} onPress={() => selectTab(name)}
                    style={[card, { minHeight: 56, flexDirection: "row", alignItems: "center", gap: spacing.md, paddingHorizontal: spacing.lg }]}>
                    <Icon name={icons[name]} size={20} color={theme.primary} />
                    <Text style={[inter(600), { fontSize: 16, color: theme.text }]}>{name}</Text>
                  </Pressable>)}
                </View>)}
                {extra.map((item) => panel(item.name, () => item.render(tab === item.name, selectTab)))}
                {panel("Profile", () => profile(tab === "Profile"))}
              </View>
            </View>
          </View>
        </ScrollView>
        <View onLayout={(event) => setBarHeight(event.nativeEvent.layout.height)}
          style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: spacing.sm }}>
          <View accessibilityRole="tablist" accessibilityLabel="Main navigation"
            onLayout={(event) => setBarWidth(event.nativeEvent.layout.width - spacing.xs * 2 - 2)}
            style={[glassBar, { borderRadius: radii.pill, flexDirection: "row", paddingHorizontal: spacing.xs, width: "100%", maxWidth: 640, alignSelf: "center" }]}>
            {barWidth > 0 && <Animated.View pointerEvents="none" testID="tab-indicator" style={{ position: "absolute", top: 4, bottom: 4, left: spacing.xs,
              width: barWidth / tabs.length, borderRadius: radii.pill, backgroundColor: isDark(theme.background) ? "rgba(244, 244, 242, 0.12)" : theme.surface,
              transform: [{ translateX: Animated.multiply(slide, barWidth / tabs.length) }] }} />}
            {tabs.map((name, index) => {
              const selected = current === name;
              return (
                <Pressable key={name} accessibilityRole="tab" accessibilityLabel={name} accessibilityState={{ selected }} aria-selected={selected}
                  ref={(view: View | null) => { tabRefs.current[index] = view; }}
                  {...(Platform.OS === "web" ? { tabIndex: selected ? 0 : -1, onKeyDown: (event: KeyboardEvent) => navigateTabs(event, index) } : {})}
                  onPress={() => selectTab(name)}
                  style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: minTouchTarget, minHeight: 56,
                    alignItems: "center", justifyContent: "center" }}>
                  <Icon name={icons[name]} size={20} color={selected ? theme.primary : theme.text} />
                  <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.3}
                    style={[inter(selected ? 700 : 600), { fontSize: 10, marginTop: spacing.xs, color: theme.text }]}>{name}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>
    </ArrowNavigationContext.Provider>
  );
}
