import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { Alert, ScreenContainer, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
const playerTabs = ["Book", "Play", "Profile"] as const;
type Tab = (typeof playerTabs)[number];

export function AppShell({ header, book, play, profile, justSetUp }: {
  header: ReactNode; book: (seePlans: () => void) => ReactNode; play?: (active: boolean) => ReactNode;
  profile: (active: boolean) => ReactNode; justSetUp?: boolean;
}) {
  const theme = useTheme();
  const tabs: readonly Tab[] = play ? playerTabs : ["Book", "Profile"];
  const [tab, setTab] = useState<Tab>("Book");
  const { width } = useWindowDimensions();
  const [hasOpenedPlay, setHasOpenedPlay] = useState(false);
  const [hasOpenedProfile, setHasOpenedProfile] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const content = useRef<View>(null);
  const tabRefs = useRef<(View | null)[]>([]);

  function selectTab(name: Tab) {
    if (name === tab) return;
    scroll.current?.scrollTo({ y: 0, animated: false });
    setTab(name);
    if (name === "Profile") setHasOpenedProfile(true);
    if (name === "Play") setHasOpenedPlay(true);
  }

  function navigateTabs(event: KeyboardEvent, index: number) {
    const next = event.key === " " ? index : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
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
              {hasOpenedProfile && <View style={{ display: tab === "Profile" ? "flex" : "none" }}>{profile(tab === "Profile")}</View>}
              {hasOpenedPlay && play && <View style={{ display: tab === "Play" ? "flex" : "none" }}>{play(tab === "Play")}</View>}
              <View style={{ display: tab === "Book" ? "flex" : "none" }}>{book(() => selectTab("Profile"))}</View>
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
  );
}
