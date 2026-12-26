import { useCallback, useEffect } from "react";
import { Badge, Button, Card, Text } from "@courtside/ui/native";
import { listRatingHistory, type RatingConfidence, type RatingHistoryEntry } from "../api/ratings";
import { displayTime, usePlayPage } from "./play-data";
import { MoreResults, PlayColumn, PlayError, PlayStatus } from "./PlayControls";
import { RouteHeading } from "./RouteHeading";

export const confidenceText = (confidence: RatingConfidence) =>
  confidence === "provisional" ? "Provisional until five rated matches" : "Established";

export function RatingHistory({ token, onBack, active, onRatingRead }: {
  token: string; onBack: () => void; active: boolean;
  onRatingRead?: (rating: { courtsideRating: number; ratingConfidence: RatingConfidence }) => void;
}) {
  const read = useCallback((cursor?: string) => listRatingHistory(token, { cursor }), [token]);
  const page = usePlayPage<RatingHistoryEntry, Awaited<ReturnType<typeof listRatingHistory>>>(read);
  useEffect(() => {
    if (page.data) onRatingRead?.(page.data);
  }, [onRatingRead, page.data]);
  return <PlayColumn>
    <RouteHeading active={active}>Rating history</RouteHeading>
    <Button variant="ghost" onPress={onBack}>Back to Profile</Button>
    <PlayStatus>{page.loading ? "Loading rating history…" : page.data?.items.length === 0 ? "No rated matches yet." : undefined}</PlayStatus>
    {!!page.error && <PlayError onRetry={page.retry}>We couldn't load your rating history.</PlayError>}
    {page.data && <Card><PlayColumn>
      <Text variant="subheading">Courtside rating</Text>
      <Text variant="metric">{Math.round(page.data.courtsideRating)}</Text>
      <Badge>{confidenceText(page.data.ratingConfidence)}</Badge>
    </PlayColumn></Card>}
    {page.data?.items.map((item) => {
      const change = Math.round(item.ratingAfter - item.ratingBefore);
      return <Card key={item.matchId}><PlayColumn>
        <Text variant="subheading">{displayTime(item.appliedAt)}</Text>
        <Text variant="label">Rating before</Text><Text variant="metric">{Math.round(item.ratingBefore)}</Text>
        <Text variant="label">Rating after</Text><Text variant="metric">{Math.round(item.ratingAfter)}</Text>
        <Text variant="label">Rating change</Text><Text variant="metric">{change > 0 ? `+${change}` : change}</Text>
        <Badge>{confidenceText(item.confidence)}</Badge>
        <Text>Rated matches: {item.ratedMatches}</Text>
        <Text>Algorithm version: {item.algorithmVersion}</Text>
      </PlayColumn></Card>;
    })}
    <MoreResults page={page} />
  </PlayColumn>;
}
