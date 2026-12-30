import { useCallback, type ReactNode } from "react";
import { View } from "react-native";
import { Button, Text, useTheme } from "@courtside/ui/native";
import { radii, spacing } from "@courtside/ui/tokens";
import { listBookings } from "../api/bookings";
import { listFeed } from "../api/feed";
import { listMatches } from "../api/play";
import { listRatingHistory } from "../api/ratings";
import { Card } from "../design/glass";
import { Reveal, Shimmer, Tilt } from "../design/motion";
import { displayTime, matchStatus, opponent, usePlayRead } from "./play-data";
import { PlayError } from "./PlayControls";
import { confidenceText } from "./RatingHistory";
import { RouteHeading } from "./RouteHeading";
import { WeekCard } from "./WeekCard";

type Read<T> = { data?: T; loading: boolean; error?: unknown; retry: () => void };

async function everyPage<T>(list: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null }>) {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await list(cursor);
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { items };
}

export function Section<T>({ title, read, failure, children }: {
  title: string; read: Read<T>; failure: string; children: (data: T) => ReactNode;
}) {
  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <Text variant="subheading">{title}</Text>
        {read.loading ? <Shimmer label={`Loading ${title}`} rows={1} />
          : read.error || !read.data ? <PlayError onRetry={read.retry}>{failure}</PlayError>
            : children(read.data)}
      </View>
    </Card>
  );
}

export function RatingTrend({ ratings }: { ratings: number[] }) {
  const theme = useTheme();
  const low = Math.min(...ratings);
  const range = Math.max(...ratings) - low || 1;
  return (
    <View accessible accessibilityRole="image"
      accessibilityLabel={`Courtside Elo over your last ${ratings.length} rated matches, from ${Math.round(ratings[0])} to ${Math.round(ratings[ratings.length - 1])}`}
      style={{ flexDirection: "row", alignItems: "flex-end", gap: spacing.xs, height: 56 }}>
      {ratings.map((rating, index) => <View key={index} style={{ flex: 1, height: 12 + (rating - low) / range * 44, borderRadius: radii.control / 2,
        backgroundColor: index === ratings.length - 1 ? theme.primary : theme.accent }} />)}
    </View>
  );
}

export function HomeScreen({ token, userId, isMinor, safetyRevision, go }: {
  token: string; userId: string; isMinor: boolean; safetyRevision: number; go: (tab: string) => void;
}) {
  const readMatches = useCallback(() => everyPage((cursor) => listMatches(token, { cursor, limit: 100 })), [token]);
  const readBookings = useCallback(() => everyPage((cursor) => listBookings(token, { cursor, limit: 100 })), [token]);
  const readRating = useCallback(() => listRatingHistory(token, { limit: 8 }), [token]);
  const readFeed = useCallback(() => listFeed(token, { limit: 3 }), [token]);
  const matches = usePlayRead(isMinor ? undefined : readMatches, safetyRevision);
  const bookings = usePlayRead(readBookings);
  const rating = usePlayRead(readRating);
  const feed = usePlayRead(readFeed, safetyRevision);

  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Home</RouteHeading>
      <Reveal>
      {!isMinor && <Section title="Next match" read={matches} failure="We couldn't load your matches.">
        {(data) => {
          const next = data.items.filter((item) => {
              const until = item.scheduledEndsAt ?? item.scheduledStartsAt;
              return (item.status === "scheduled" || item.status === "unscheduled") && (!until || Date.parse(until) >= Date.now());
            })
            .sort((a, b) => (a.scheduledStartsAt ? Date.parse(a.scheduledStartsAt) : Number.MAX_VALUE)
              - (b.scheduledStartsAt ? Date.parse(b.scheduledStartsAt) : Number.MAX_VALUE))[0];
          return <>
            {next ? <>
              <Text variant="heading">You vs. {opponent(next, userId)}</Text>
              <Text>{next.scheduledStartsAt ? displayTime(next.scheduledStartsAt) : matchStatus[next.status]}</Text>
            </> : <Text>No upcoming match.</Text>}
            <Button onPress={() => go("Play")}>Open matches</Button>
          </>;
        }}
      </Section>}
      </Reveal>
      <Reveal delay={60}>
      <Section title="Upcoming booking" read={bookings} failure="We couldn't load your bookings.">
        {(data) => {
          const next = data.items.filter((item) => (item.status === "confirmed" || item.status === "pending") && Date.parse(item.startsAt) > Date.now())
            .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0];
          return <>
            <Text>{next ? `${displayTime(next.startsAt)}${next.status === "pending" ? " · Pending" : ""}` : "Nothing booked yet."}</Text>
            <Button variant="secondary" onPress={() => go("Book")}>{next ? "View bookings" : "Book a court"}</Button>
          </>;
        }}
      </Section>
      </Reveal>
      <Reveal delay={120}>
      <Section title="Courtside Elo" read={rating} failure="We couldn't load your rating.">
        {(data) => {
          const trend = [...data.items].sort((a, b) => Date.parse(a.appliedAt) - Date.parse(b.appliedAt)).map((item) => item.ratingAfter);
          return <Tilt label={`Courtside Elo ${Math.round(data.courtsideRating)}. Open your profile`} onPress={() => go("Profile")}>
            <View style={{ gap: spacing.md }}>
              <Reveal trigger={data.courtsideRating}><Text variant="metric">{Math.round(data.courtsideRating)}</Text></Reveal>
              <Text variant="caption">{confidenceText(data.ratingConfidence)}</Text>
              {trend.length > 1 && <RatingTrend ratings={trend} />}
            </View>
          </Tilt>;
        }}
      </Section>
      </Reveal>
      <WeekCard token={token} />
      {!isMinor && <Card>
        <View style={{ gap: spacing.md }}>
          <Text variant="subheading">Public Courts</Text>
          <Text>Find a Chicago park court and a partner who matches your playstyle and UTR or Courtside Elo.</Text>
          <Button variant="secondary" onPress={() => go("Courts")}>Find public courts</Button>
        </View>
      </Card>}
      <Card>
        <View style={{ gap: spacing.md }}>
          <Text variant="subheading">AI Coach</Text>
          <Text>Upload a stroke and replay it with tracking lines and joint angles.</Text>
          <Button variant="secondary" onPress={() => go("AI Coach")}>Open AI Coach</Button>
        </View>
      </Card>
      <Section title="From your feed" read={feed} failure="We couldn't load your feed.">
        {(data) => <>
          {data.items.length ? data.items.slice(0, 3).map((post) => <View key={post.id} style={{ gap: spacing.xs }}>
            <Text variant="label">{post.authorDisplayName}</Text>
            <Text>{post.text}</Text>
          </View>) : <Text>No posts yet.</Text>}
          <Button variant="ghost" onPress={() => go("Challenges")}>Open Challenges</Button>
        </>}
      </Section>
    </View>
  );
}
