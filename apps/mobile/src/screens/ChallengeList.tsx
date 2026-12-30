import { useCallback, useState } from "react";
import { View } from "react-native";
import { Button, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { getStandings, joinChallenge, leaveChallenge, listChallenges, type Challenge } from "../api/challenges";
import { LeaderboardRow } from "../design/components";
import { Card } from "../design/glass";
import { Reveal, Shimmer } from "../design/motion";
import { bookingKey } from "./booking-attempt";
import { code, usePlayRead } from "./play-data";
import { PlayError } from "./PlayControls";
import { RouteHeading } from "./RouteHeading";

const windows = { weekly: "Weekly", monthly: "Monthly", custom: "Limited time" };

function ChallengeCard({ token, isMinor, userId, challenge }: { token: string; isMinor: boolean; userId: string; challenge: Challenge }) {
  const read = useCallback(() => getStandings(token, challenge.id), [token, challenge.id]);
  const standings = usePlayRead(read);
  const [joined, setJoined] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const mine = standings.data?.myEntry;
  const enrolled = joined ?? !!standings.data?.myEnrollment;
  const ends = new Date(challenge.endsAt).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

  async function toggle() {
    setBusy(true);
    setFailed(false);
    try {
      if (enrolled) await leaveChallenge(token, challenge.id);
      else await joinChallenge(token, challenge.id, bookingKey());
      setJoined(!enrolled);
      standings.retry();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <Text variant="subheading">{challenge.name}</Text>
        <Text variant="caption">{windows[challenge.window]} · ends {ends} · ranked by {challenge.unit}</Text>
        {mine && <Reveal trigger={mine.rank}><Text variant="label">Your rank #{mine.rank} · {mine.score} {mine.unit}</Text></Reveal>}
        {standings.loading ? <Text>Loading standings…</Text>
          : standings.error || !standings.data ? <PlayError onRetry={standings.retry}>Standings aren't available right now.</PlayError>
            : standings.data.items.length ? standings.data.items.map((entry) => <LeaderboardRow key={entry.playerId} rank={entry.rank}
              name={entry.displayName} metric={`${entry.score} ${entry.unit}`} isCurrentUser={entry.playerId === userId} />)
              : <Text>No ranked players yet.</Text>}
        {!isMinor && <Button variant={enrolled ? "secondary" : "primary"} disabled={busy} onPress={toggle}>
          {enrolled ? "Leave challenge" : "Join challenge"}
        </Button>}
        {failed && <View accessibilityRole="alert"><Text>That didn't go through. Try again.</Text></View>}
      </View>
    </Card>
  );
}

export function ChallengeList({ token, isMinor, userId, shown }: { token: string; isMinor: boolean; userId: string; shown: boolean }) {
  const read = useCallback(() => listChallenges(token), [token]);
  const list = usePlayRead(read);
  return (
    <View style={{ gap: spacing.lg, display: shown ? "flex" : "none" }}>
      <RouteHeading>Challenges</RouteHeading>
      {list.loading ? <Shimmer label="Loading challenges" />
        : code(list.error) === "NOT_FOUND" ? <Text>Challenges aren't available on this server yet.</Text>
          : list.error || !list.data ? <PlayError onRetry={list.retry}>We couldn't load challenges.</PlayError>
            : !list.data.length ? <Text>No active challenges.</Text> : <>
              {list.data.map((challenge, index) => <Reveal key={challenge.id} delay={index * 60}>
                <ChallengeCard token={token} isMinor={isMinor} userId={userId} challenge={challenge} />
              </Reveal>)}
              <Text variant="caption">Standings list screened adults who turned on leaderboard visibility.</Text>
            </>}
    </View>
  );
}
