import { useCallback, useEffect, useState } from "react";
import { BackHandler, Platform, View } from "react-native";
import { Button, Card, Text } from "@courtside/ui/native";
import type { Account } from "../api/auth";
import type { Page } from "../api/bookings";
import { getPlay, listMatches, type SinglesMatch } from "../api/play";
import { GauntletScreen } from "./GauntletScreen";
import { LeaderboardScreen } from "./LeaderboardScreen";
import { LeaguesScreen } from "./LeaguesScreen";
import { MatchScreen } from "./MatchScreen";
import { ageRestricted, code, competitionNotice, displayTime, matchStatus, opponent, usePlayPage, usePlayRead } from "./play-data";
import { MoreResults, PlayColumn, PlayError, PlayStatus } from "./PlayControls";
import { RouteHeading } from "./RouteHeading";

type Route = { name: "Play" | "Leagues" | "Matches" | "Gauntlet" | "Leaderboards" } | { name: "Run" | "Match"; id: string };

const isUpcoming = (match: SinglesMatch) => match.status === "scheduled" || match.status === "unscheduled";

function MatchCard({ match, userId, onOpen }: { match: SinglesMatch; userId: string; onOpen: () => void }) {
  const name = opponent(match, userId);
  return <Card><PlayColumn>
    <Text variant="subheading">{name}</Text>
    <Text>{matchStatus[match.status]}</Text>
    {match.scheduledStartsAt && <Text>Agreed start: {displayTime(match.scheduledStartsAt)}</Text>}
    <Button variant="secondary" accessibilityLabel={`View match with ${name}`} onPress={onOpen}>View match</Button>
  </PlayColumn></Card>;
}

export function PlayScreen({ token, account, active, safetyRevision, externalSafetyRevision, onBlocked, onRatingChanged }: {
  token: string; account: Account; active: boolean; safetyRevision: number; onBlocked: () => void; onRatingChanged?: () => void;
  externalSafetyRevision?: number;
}) {
  const [routes, setRoutes] = useState<Route[]>([{ name: "Play" }]);
  const [leaguesOpened, setLeaguesOpened] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const [matchRevision, setMatchRevision] = useState(0);
  const [authorized, setAuthorized] = useState(false);
  const route = routes[routes.length - 1];
  const mayParticipate = account.isMinor === false && account.roles.includes("player");
  const readOverview = useCallback(() => getPlay(token), [token]);
  const readMatches = useCallback((cursor?: string) => listMatches(token, { cursor, limit: 20 }), [token]);
  const overview = usePlayRead(readOverview);
  const matches = usePlayPage<SinglesMatch, Page<SinglesMatch>>(mayParticipate && !restricted ? readMatches : undefined,
    `${safetyRevision}:${matchRevision}`);
  const serverDenied = ageRestricted(matches.error) || code(matches.error) === "FORBIDDEN";
  const denied = !mayParticipate || restricted || serverDenied;
  const eligible = !denied && (!matches.loading || authorized);
  useEffect(() => {
    if (serverDenied) setRestricted(true);
    if (!denied && !matches.loading) setAuthorized(true);
  }, [denied, matches.loading, serverDenied]);
  const restrict = useCallback(() => setRestricted(true), []);
  const refreshMatches = (match?: SinglesMatch) => {
    setMatchRevision((value) => value + 1);
    if (match?.status === "confirmed" && match.result) onRatingChanged?.();
  };
  const back = useCallback(() => setRoutes((current) => current.length > 1 ? current.slice(0, -1) : current), []);
  const go = (next: Route) => {
    if (next.name === "Leagues") setLeaguesOpened(true);
    setRoutes((current) => [...current, next]);
  };

  useEffect(() => {
    if (!active || routes.length < 2 || route.name === "Leagues" || Platform.OS === "web") return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => listener.remove();
  }, [active, routes.length, route.name, back]);

  const next = matches.data?.items.filter((item) => item.status !== "confirmed" && item.status !== "forfeited")
    .sort((a, b) => Number(isUpcoming(b)) - Number(isUpcoming(a)) ||
      (a.scheduledStartsAt ? Date.parse(a.scheduledStartsAt) : Number.MAX_VALUE) -
      (b.scheduledStartsAt ? Date.parse(b.scheduledStartsAt) : Number.MAX_VALUE))[0];
  const matchesError = matches.error && !denied;
  const openMatch = (id: string) => go({ name: "Match", id });

  return <PlayColumn>
    {route.name === "Play" && <>
      <RouteHeading active={active}>Play</RouteHeading>
      {(!overview.data || overview.data.leagues) && <Button variant="secondary" onPress={() => go({ name: "Leagues" })}>Leagues</Button>}
      {eligible && (!overview.data || overview.data.matches) && <Button variant="secondary" onPress={() => go({ name: "Matches" })}>Matches</Button>}
      {(!overview.data || overview.data.gauntletRuns) && <Button variant="secondary" onPress={() => go({ name: "Gauntlet" })}>Gauntlet</Button>}
      <Button variant="secondary" onPress={() => go({ name: "Leaderboards" })}>Leaderboards</Button>
      <PlayStatus>{overview.loading ? "Loading Play…" : undefined}</PlayStatus>
      {!!overview.error && <PlayError onRetry={overview.retry}>We couldn't load Play.</PlayError>}
      <PlayStatus>{matches.loading ? "Loading your matches…" : undefined}</PlayStatus>
      {denied && <Text>{competitionNotice}</Text>}
      {!!matchesError && <PlayError onRetry={matches.retry}>We couldn't load your matches.</PlayError>}
      {next ? <>
        <Text variant="heading">Next assigned match</Text>
        <MatchCard match={next} userId={account.id} onOpen={() => openMatch(next.id)} />
      </> : eligible && matches.data?.items.length === 0 && <>
        <Text>No matches yet.</Text><Button onPress={() => go({ name: "Leagues" })}>Find a league</Button>
      </>}
    </>}
    {leaguesOpened && <View style={{ display: route.name === "Leagues" ? "flex" : "none" }}>
      <LeaguesScreen token={token} userId={account.id} eligible={eligible} revision={safetyRevision}
        onBack={back} onRestricted={restrict} active={route.name === "Leagues" && active} />
    </View>}
    {route.name === "Matches" && <>
      <RouteHeading>Matches</RouteHeading>
      <Button variant="ghost" onPress={back}>Back to Play</Button>
      <PlayStatus>{matches.loading ? "Loading your matches…" : matches.data?.items.length === 0 ? "No matches yet." : undefined}</PlayStatus>
      {denied && <Text>{competitionNotice}</Text>}
      {!!matchesError && <PlayError onRetry={matches.retry}>We couldn't load your matches.</PlayError>}
      {matches.data?.items.map((match) => <MatchCard key={match.id} match={match} userId={account.id} onOpen={() => openMatch(match.id)} />)}
      <MoreResults page={matches} />
    </>}
    {route.name === "Match" && !denied && <MatchScreen key={route.id} token={token} userId={account.id} id={route.id}
      safetyRevision={externalSafetyRevision} onBack={back} onChange={refreshMatches} onBlocked={onBlocked} onRestricted={restrict} />}
    {route.name === "Match" && denied && <>
      <RouteHeading>Schedule match</RouteHeading>
      <Button variant="ghost" onPress={back}>Back</Button><Text>{competitionNotice}</Text>
    </>}
    {(route.name === "Gauntlet" || route.name === "Run") && <GauntletScreen token={token} eligible={eligible}
      checkingEligibility={matches.loading} runId={route.name === "Run" ? route.id : undefined} revision={safetyRevision}
      externalSafetyRevision={externalSafetyRevision}
      onBack={back} onRun={(id) => go({ name: "Run", id })} onBackFromRun={back} onMatch={openMatch} onBlocked={onBlocked} onRestricted={restrict} />}
    {route.name === "Leaderboards" && <LeaderboardScreen token={token} eligible={eligible}
      checkingEligibility={matches.loading} revision={safetyRevision} onBack={back} onRestricted={restrict} />}
  </PlayColumn>;
}
