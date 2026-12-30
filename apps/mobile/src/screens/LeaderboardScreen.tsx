import { useCallback, useId, useState } from "react";
import { View } from "react-native";
import { Button, Card, Input, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { listClubs, type Club, type Page } from "../api/bookings";
import { getVisibility, listLeaderboard, setVisibility, type LeaderboardEntry, type LeaderboardScope } from "../api/ratings";
import { ageRestricted, code, usePlayPage, usePlayRead, usePlayWrite } from "./play-data";
import { MoreResults, PlayChoice, PlayColumn, PlayError, PlayStatus, RankingTable, useWidePlay } from "./PlayControls";
import { RouteHeading } from "./RouteHeading";

const scopes = ["City", "Club", "Court"] as const;
type Scope = (typeof scopes)[number];
const restricted = "Only screened adults can appear on leaderboards. Your rating history is still private.";

export function LeaderboardScreen({ token, eligible, checkingEligibility, revision, onBack, onRestricted }: {
  token: string; eligible: boolean; checkingEligibility: boolean; revision: number; onBack?: () => void; onRestricted: () => void;
}) {
  const scopeId = useId();
  const clubId = useId();
  const [scope, setScope] = useState<Scope>();
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [club, setClub] = useState<Club>();
  const [court, setCourt] = useState("");
  const [filters, setFilters] = useState<{ scope: LeaderboardScope; label: string }>();
  const [problem, setProblem] = useState<string>();
  const [visibilityError, setVisibilityError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const write = usePlayWrite();
  const read = useCallback((cursor?: string) => {
    if (!filters) return Promise.reject(new Error("Choose a ranking"));
    return listLeaderboard(token, filters.scope, { cursor });
  }, [token, filters]);
  const clubsRead = useCallback((cursor?: string) => listClubs(token, { cursor }), [token]);
  const visibilityRead = useCallback(() => getVisibility(token), [token]);
  const rankings = usePlayPage<LeaderboardEntry, Page<LeaderboardEntry>>(filters ? read : undefined, revision);
  const clubs = usePlayPage<Club, Page<Club>>(scope === "Club" || scope === "Court" ? clubsRead : undefined);
  const visibility = usePlayRead(eligible ? visibilityRead : undefined);
  const rankingUnavailable = code(rankings.error) === "LEADERBOARD_SCOPE_NOT_FOUND";
  const wide = useWidePlay();

  function apply() {
    setProblem(undefined);
    if (scope === "City" && city.trim() && state.trim()) {
      setFilters({ scope: { city: city.trim(), state: state.trim() }, label: `${city.trim()}, ${state.trim()}` });
    } else if (scope === "Club" && club) {
      setFilters({ scope: { clubId: club.id }, label: club.name });
    } else if (scope === "Court" && club && court.trim()) {
      setFilters({ scope: { clubId: club.id, courtName: court.trim() }, label: `${court.trim()} at ${club.name}` });
    } else setProblem(scope === "City" ? "Enter both a city and a state." : scope === "Court" ? "Choose a club and enter a court name." : "Choose a club.");
  }

  function toggle() {
    if (!eligible || !visibility.data) return;
    const next = !visibility.data.visible;
    setVisibilityError(undefined);
    setNotice(undefined);
    void write.run(String(next), async (key) => {
      const result = await setVisibility(token, next, key);
      visibility.replace(result);
      if (filters) rankings.retry();
      setNotice(result.visible ? "Leaderboard visibility is on." : "Leaderboard visibility is off.");
    }, (cause) => {
      if (ageRestricted(cause)) onRestricted();
      else {
        setVisibilityError("We couldn't save visibility. Check the current setting and try again.");
        visibility.retry();
      }
    });
  }

  return <PlayColumn>
    <RouteHeading>Leaderboards</RouteHeading>
    {onBack && <Button variant="ghost" onPress={onBack}>Back to Play</Button>}
    <Card><PlayColumn>
      <Text variant="heading">Visibility</Text>
      <PlayStatus>{write.busy ? "Saving visibility" : visibility.loading || checkingEligibility ? "Loading visibility…" : notice}</PlayStatus>
      {!eligible && !checkingEligibility && <Text>{restricted}</Text>}
      {visibilityError && <PlayError focus>{visibilityError}</PlayError>}
      {!!visibility.error && <PlayError onRetry={visibility.retry}>We couldn't load your visibility setting.</PlayError>}
      {eligible && visibility.data && <PlayChoice role="switch" label="Show me on leaderboards" checked={visibility.data.visible}
        onPress={toggle} disabled={write.busy} />}
    </PlayColumn></Card>
    <Card><PlayColumn>
      <View nativeID={scopeId}><Text variant="heading">Ranking scope</Text></View>
      <Text>Rankings reflect verified play at the selected venue, not players' home cities.</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Ranking scope" aria-labelledby={scopeId} style={{ gap: spacing.sm }}>
        {scopes.map((value) => <PlayChoice key={value} label={value} checked={value === scope} onPress={() => {
          setScope(value); setFilters(undefined); setProblem(undefined);
        }} />)}
      </View>
      {scope === "City" && <>
        <Input label="City" value={city} onChangeText={setCity} />
        <Input label="State" value={state} onChangeText={setState} />
      </>}
      {(scope === "Club" || scope === "Court") && <>
        <View nativeID={clubId}><Text variant="subheading">Choose a club</Text></View>
        <PlayStatus>{clubs.loading ? "Loading clubs…" : clubs.data?.items.length === 0 ? "No clubs are available." : undefined}</PlayStatus>
        {!!clubs.error && <PlayError onRetry={clubs.retry}>We couldn't load clubs.</PlayError>}
        <View accessibilityRole="radiogroup" accessibilityLabel="Choose a club" aria-labelledby={clubId} style={{ gap: spacing.sm }}>
          {clubs.data?.items.map((item) => <PlayChoice key={item.id} label={`${item.name} · ${item.city}, ${item.state}`}
            checked={club?.id === item.id} onPress={() => { setClub(item); setCourt(""); }} />)}
        </View>
        <MoreResults page={clubs} />
        {scope === "Court" && <Input label="Court name" helperText="Enter the name shown in the club's court availability." value={court} onChangeText={setCourt} />}
      </>}
      {problem && <PlayError focus>{problem}</PlayError>}
      {scope && <Button onPress={apply}>Show rankings</Button>}
    </PlayColumn></Card>
    <PlayStatus>{rankings.loading ? "Loading rankings…" : rankings.data && filters
      ? rankings.data.items.length ? `Rankings for ${filters.label} updated.` : `No verified results for ${filters.label} yet.`
      : !filters ? "Choose a city, club or court." : undefined}</PlayStatus>
    {rankingUnavailable ? <PlayError>This ranking is unavailable. Choose another scope.</PlayError>
      : !!rankings.error && <PlayError onRetry={rankings.retry}>We couldn't load rankings.</PlayError>}
    {wide ? <RankingTable label="Leaderboard" columns={["Rank", "Player", "Courtside Elo"]}
      rows={rankings.data?.items.map((row) => ({ key: `${row.rank}-${row.displayName}`,
        cells: [<Text>{row.rank}</Text>, <Text>{row.displayName}</Text>, <Text variant="metric">{Math.round(row.courtsideRating)}</Text>] })) ?? []} />
      : rankings.data?.items.map((item) => <Card key={item.rank + item.displayName}><PlayColumn>
      <Text variant="subheading">{item.displayName}</Text>
      <Text>Rank: {item.rank}</Text>
      <Text variant="label">Courtside Elo</Text><Text variant="metric">{Math.round(item.courtsideRating)}</Text>
    </PlayColumn></Card>)}
    <MoreResults page={rankings} />
  </PlayColumn>;
}
