import { useCallback } from "react";
import { View } from "react-native";
import { Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { listActivitySessions } from "../api/sessions";
import { Card } from "../design/glass";
import { usePlayRead } from "./play-data";
import { PlayError } from "./PlayControls";

const weekMs = 7 * 24 * 60 * 60 * 1000;

export function Stat({ value, label }: { value: string; label: string }) {
  return (
    <View style={{ flexGrow: 1, flexBasis: 80 }}>
      <Text variant="metric">{value}</Text>
      <Text variant="caption">{label}</Text>
    </View>
  );
}

export function WeekCard({ token }: { token: string }) {
  const read = useCallback(() => listActivitySessions(token, { limit: 100 }), [token]);
  const sessions = usePlayRead(read);
  const now = Date.now();
  const recent = sessions.data?.items.filter((item) => {
    const startedAt = Date.parse(item.startsAt);
    return startedAt >= now - weekMs && startedAt <= now;
  }) ?? [];
  const hours = recent.reduce((sum, item) => sum + (Date.parse(item.endsAt) - Date.parse(item.startsAt)) / 3_600_000, 0);

  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <Text variant="subheading">Last 7 days</Text>
        {sessions.loading ? <Text>Loading your week…</Text>
          : sessions.error ? <PlayError onRetry={sessions.retry}>We couldn't load your sessions.</PlayError>
            : recent.length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.md }}>
                <Stat value={String(recent.length)} label={recent.length === 1 ? "session" : "sessions"} />
                <Stat value={hours.toFixed(1)} label="hours on court" />
              </View>
            ) : <Text>No sessions logged in the last 7 days.</Text>}
      </View>
    </Card>
  );
}
