import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { Alert, ScreenContainer, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import { ArrowNavigationContext, RouteFocusContext } from "./RouteHeading";
type Extra = { name: string; render: (active: boolean, go: (tab: string) => void) => ReactNode };

export function AppShell({ header, book, profile, justSetUp, extra = [] }: {
  header: ReactNode; book: (seePlans: () => void) => ReactNode; profile: ReactNode; justSetUp?: boolean; extra?: Extra[];
}) {
  const theme = useTheme();
  const tabs = ["Book", ...extra.map((item) => item.name), "Profile"];
  const [tab, setTab] = useState("Book");
  const [opened, setOpened] = useState<string[]>([]);
  const scroll = useRef<ScrollView>(null);
  const tabRefs = useRef<(View | null)[]>([]);
  const arrowed = useRef(false);

  function selectTab(name: string) {
    if (name === tab) return;
    scroll.current?.scrollTo({ y: 0, animated: false });
    setTab(name);
    setOpened((current) => current.includes(name) ? current : [...current, name]);
  }

  function navigateTabs(event: KeyboardEvent, index: number) {
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
      : event.key === "ArrowRight" ? (index + 1) % tabs.length : -1;
    if (next < 0) return;
    event.preventDefault();
    arrowed.current = true;
    selectTab(tabs[next]);
    tabRefs.current[next]?.focus();
  }

  return (
    <ArrowNavigationContext.Provider value={arrowed}>
      <View style={{ flex: 1 }}>
        <ScrollView ref={scroll} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }}>
          <ScreenContainer>
            <View style={{ gap: spacing.xl, width: "100%", maxWidth: 480, alignSelf: "center" }}>
              {header}
              {tab === "Book" && justSetUp && <Alert variant="success">You're set up.</Alert>}
              {opened.includes("Profile") && <RouteFocusContext.Provider value={tab === "Profile"}>
                <View style={{ display: tab === "Profile" ? "flex" : "none" }}>{profile}</View>
              </RouteFocusContext.Provider>}
              {extra.map((item) => opened.includes(item.name) && (
                <RouteFocusContext.Provider key={item.name} value={tab === item.name}>
                  <View style={{ display: tab === item.name ? "flex" : "none" }}>{item.render(tab === item.name, selectTab)}</View>
                </RouteFocusContext.Provider>
              ))}
              <RouteFocusContext.Provider value={tab === "Book"}>
                <View style={{ display: tab === "Book" ? "flex" : "none" }}>{book(() => selectTab("Profile"))}</View>
              </RouteFocusContext.Provider>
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
                onPress={() => { arrowed.current = false; selectTab(name); }}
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
