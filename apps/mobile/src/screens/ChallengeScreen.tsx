import { useContext, useState, type ReactNode } from "react";
import { View } from "react-native";
import { Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { Segmented } from "../design/glass";
import { ChallengeList } from "./ChallengeList";
import { FeedNavigationContext } from "./AppShell";
import { LeaderboardScreen } from "./LeaderboardScreen";
import { RouteFocusContext } from "./RouteHeading";
import { WeekCard } from "./WeekCard";

const segments = ["Challenges", "Activity", "Leaderboards"] as const;
type Segment = (typeof segments)[number];

export function ChallengeScreen({ token, userId, isMinor, active, safetyRevision, activity, initialSegment = "Challenges" }: {
  token: string; userId: string; isMinor: boolean; active: boolean; safetyRevision: number;
  activity: ReactNode; initialSegment?: Segment;
}) {
  const [segment, setSegment] = useState<Segment>(initialSegment);
  const [opened, setOpened] = useState<Segment[]>([initialSegment]);
  const [restricted, setRestricted] = useState(false);
  const feed = useContext(FeedNavigationContext);

  function select(next: Segment) {
    setSegment(next);
    setOpened((current) => current.includes(next) ? current : [...current, next]);
  }

  const panel = (name: Segment, content: (shown: boolean) => ReactNode) => opened.includes(name) && (
    <RouteFocusContext.Provider value={active && segment === name}>
      <View style={{ display: segment === name ? "flex" : "none", gap: spacing.lg }}>{content(active && segment === name)}</View>
    </RouteFocusContext.Provider>
  );

  return (
    <View style={{ gap: spacing.lg }}>
      <Segmented label="Challenge sections" options={segments} value={segment} onChange={select} />
      {panel("Challenges", (shown) => <ChallengeList token={token} isMinor={isMinor} userId={userId} shown={shown} />)}
      {panel("Activity", (shown) => <>
        {shown && <WeekCard token={token} />}
        <FeedNavigationContext.Provider value={feed && { ...feed, active: shown }}>{activity}</FeedNavigationContext.Provider>
      </>)}
      {panel("Leaderboards", () => isMinor || restricted
        ? <Text>Only screened adults can appear on leaderboards. Your rating history is still private.</Text>
        : <LeaderboardScreen token={token} eligible checkingEligibility={false} revision={safetyRevision} onRestricted={() => setRestricted(true)} />)}
    </View>
  );
}
