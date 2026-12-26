import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { Alert, Card, ScreenContainer, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import { RouteHeading } from "./RouteHeading";

const tabs = ["Book", "Play", "Feed", "AI Coach", "Profile"] as const;
const placeholder = {
  Book: "Court discovery is coming to this tab.",
  Play: "Matches and challenges are coming to this tab.",
  Feed: "Player and club updates are coming to this tab.",
  "AI Coach": "AI coaching is coming to this tab.",
};

export function AppShell({ header, book, profile, justSetUp }: {
  header: ReactNode; book: (seePlans: () => void) => ReactNode; profile: (plansRequest: number) => ReactNode; justSetUp?: boolean;
}) {
  const theme = useTheme();
  const [tab, setTab] = useState<(typeof tabs)[number]>("Book");
  const [hasOpenedProfile, setHasOpenedProfile] = useState(false);
  const [plansRequest, setPlansRequest] = useState(0);
  const scroll = useRef<ScrollView>(null);
  const tabRefs = useRef<(View | null)[]>([]);

  function selectTab(name: (typeof tabs)[number]) {
    if (name === tab) return;
    scroll.current?.scrollTo({ y: 0, animated: false });
    setTab(name);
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
      <ScrollView ref={scroll} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }}>
        <ScreenContainer>
          <View style={{ gap: spacing.xl, width: "100%", maxWidth: 480, alignSelf: "center" }}>
            {header}
            {tab === "Book" && justSetUp && <Alert variant="success">You're set up.</Alert>}
            {hasOpenedProfile && <View style={{ display: tab === "Profile" ? "flex" : "none" }}>{profile(plansRequest)}</View>}
            <View style={{ display: tab === "Book" ? "flex" : "none" }}>{book(() => {
              setPlansRequest((value) => value + 1);
              selectTab("Profile");
            })}</View>
            {tab !== "Profile" && tab !== "Book" && (
              <>
                <RouteHeading>{tab}</RouteHeading>
                <Card><Text>{placeholder[tab]}</Text></Card>
              </>
            )}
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
  );
}
