import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { Alert, ScreenContainer, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import { ArrowNavigationContext, RouteFocusContext } from "./RouteHeading";
type Extra = { name: string; render: (active: boolean, go: (tab: string) => void) => ReactNode };

export function AppShell({ header, book, play, profile, justSetUp, extra = [] }: {
  header: ReactNode; book: (seePlans: () => void) => ReactNode; play?: (active: boolean) => ReactNode;
  profile: (active: boolean) => ReactNode; justSetUp?: boolean; extra?: Extra[];
}) {
  const theme = useTheme();
  const panels: Extra[] = [...(play ? [{ name: "Play", render: play }] : []), ...extra];
  const tabs = ["Book", ...panels.map((item) => item.name), "Profile"];
  const { width } = useWindowDimensions();
  const [tab, setTab] = useState("Book");
  const [opened, setOpened] = useState<string[]>([]);
  const scroll = useRef<ScrollView>(null);
  const content = useRef<View>(null);
  const tabRefs = useRef<(View | null)[]>([]);
  const arrowed = useRef(false);

  function selectTab(name: string, fromTablist = false) {
    arrowed.current = fromTablist;
    if (name === tab) return;
    scroll.current?.scrollTo({ y: 0, animated: false });
    setTab(name);
    setOpened((current) => current.includes(name) ? current : [...current, name]);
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
        <ScrollView ref={scroll} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }}>
          <ScreenContainer>
            <View style={{ gap: spacing.xl, width: "100%", maxWidth: tab === "Play" && Platform.OS === "web" && width >= 768 ? 960 : 480, alignSelf: "center" }}>
              {Platform.OS === "web" && <Pressable accessibilityRole="link" accessibilityLabel="Skip to content"
                onPress={() => content.current?.focus()}
                {...{ onKeyDown: (event: KeyboardEvent) => {
                  if (event.key !== " ") return;
                  event.preventDefault();
                  content.current?.focus();
                } }}
                style={{ alignSelf: "flex-start", minHeight: minTouchTarget, minWidth: minTouchTarget, justifyContent: "center" }}>
                <Text>Skip to content</Text>
              </Pressable>}
              {header}
              {tab === "Book" && justSetUp && <Alert variant="success">You're set up.</Alert>}
              <View ref={content} {...(Platform.OS === "web" ? { tabIndex: -1, role: "main" } : {})}>
                {opened.includes("Profile") && <RouteFocusContext.Provider value={tab === "Profile"}>
                  <View style={{ display: tab === "Profile" ? "flex" : "none" }}>{profile(tab === "Profile")}</View>
                </RouteFocusContext.Provider>}
                {panels.map((item) => opened.includes(item.name) && (
                  <RouteFocusContext.Provider key={item.name} value={tab === item.name}>
                    <View style={{ display: tab === item.name ? "flex" : "none" }}>{item.render(tab === item.name, selectTab)}</View>
                  </RouteFocusContext.Provider>
                ))}
                <RouteFocusContext.Provider value={tab === "Book"}>
                  <View style={{ display: tab === "Book" ? "flex" : "none" }}>{book(() => selectTab("Profile"))}</View>
                </RouteFocusContext.Provider>
              </View>
            </View>
          </ScreenContainer>
        </ScrollView>
        <View accessibilityRole="tablist" accessibilityLabel="Main navigation"
          style={{ flexDirection: "row", borderTopWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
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
    </ArrowNavigationContext.Provider>
  );
}
