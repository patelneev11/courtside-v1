import { useCallback, useEffect, useState } from "react";
import { BackHandler, Platform } from "react-native";
import { Button, Card, Input, Text } from "@courtside/ui/native";
import { listDivisions, listLeagues, listStandings, type DivisionStanding, type League, type LeagueDivision } from "../api/play";
import type { Page } from "../api/bookings";
import { money } from "./court-format";
import { ageRestricted, code, competitionNotice, displayTime, usePlayPage } from "./play-data";
import { LeagueEnrollment } from "./LeagueEnrollment";
import { MoreResults, PlayColumn, PlayError, PlayStatus, RankingTable, useWidePlay } from "./PlayControls";
import { RouteHeading } from "./RouteHeading";

const unavailable = "League entry is unavailable.";
const unavailableCodes = ["LEAGUE_NOT_FOUND", "DIVISION_NOT_FOUND"];

function LeagueSummary({ league }: { league: League }) {
  return <>
    <Text variant="subheading">{league.name}</Text>
    <Text>{league.city}, {league.state}</Text>
    <Text>Starts: {displayTime(league.startsAt)}</Text>
    <Text>Ends: {displayTime(league.endsAt)}</Text>
    <Text>Entry fee: {money(league.feeCents, league.currency)}</Text>
  </>;
}

function Standings({ token, leagueId, division, revision, onBack, active }: {
  token: string; leagueId: string; division: LeagueDivision; revision: number; onBack: () => void; active: boolean;
}) {
  const read = useCallback((cursor?: string) => listStandings(token, leagueId, division.id, { cursor }), [token, leagueId, division.id]);
  const page = usePlayPage<DivisionStanding, Page<DivisionStanding>>(read, revision);
  const wide = useWidePlay();
  const error = ageRestricted(page.error) ? competitionNotice : unavailableCodes.includes(code(page.error) ?? "") ? unavailable
    : code(page.error) === "FORBIDDEN" ? "Standings are visible only to members of this division."
      : page.error ? "We couldn't load standings." : undefined;
  return <PlayColumn>
    <RouteHeading active={active}>Division standings</RouteHeading>
    <Button variant="ghost" onPress={onBack}>Back to league</Button>
    <Text variant="heading">{division.name}</Text>
    <PlayStatus>{page.loading ? "Loading standings…" : page.data?.items.length === 0 ? "No results yet." : undefined}</PlayStatus>
    {error && <PlayError onRetry={code(page.error) === "FORBIDDEN" || unavailableCodes.includes(code(page.error) ?? "") ? undefined : page.retry}>{error}</PlayError>}
    {wide ? <RankingTable label="Division standings" columns={["Rank", "Player", "Wins", "Losses"]}
      rows={page.data?.items.map((row) => ({ key: `${row.rank}-${row.displayName}`,
        cells: [<Text>{row.rank}</Text>, <Text>{row.displayName}</Text>, <Text>{row.wins}</Text>, <Text>{row.losses}</Text>] })) ?? []} />
      : page.data?.items.map((row) => <Card key={row.rank + row.displayName}><PlayColumn>
      <Text variant="subheading">{row.displayName}</Text><Text>Rank: {row.rank}</Text>
      <Text>Wins: {row.wins}</Text><Text>Losses: {row.losses}</Text>
    </PlayColumn></Card>)}
    <MoreResults page={page} />
  </PlayColumn>;
}

function LeagueDetails({ token, userId, league, eligible, revision, onBack, onRestricted, active, division, onDivision }: {
  token: string; userId: string; league: League; eligible: boolean; revision: number; onBack: () => void; onRestricted: () => void; active: boolean;
  division?: LeagueDivision; onDivision: (division: LeagueDivision) => void;
}) {
  const read = useCallback((cursor?: string) => listDivisions(token, league.id, { cursor }), [token, league.id]);
  const page = usePlayPage<LeagueDivision, Page<LeagueDivision>>(read);
  if (division && eligible) return <Standings token={token} leagueId={league.id} division={division} revision={revision} active={active}
    onBack={onBack} />;
  return <PlayColumn>
    <RouteHeading active={active}>League details</RouteHeading>
    <Button variant="ghost" onPress={onBack}>Back to leagues</Button>
    {code(page.error) === "LEAGUE_NOT_FOUND" ? <PlayError>{unavailable}</PlayError> : <>
      <Card><PlayColumn><LeagueSummary league={league} /></PlayColumn></Card>
      <Text variant="heading">Divisions</Text>
      <PlayStatus>{page.loading ? "Loading divisions…" : page.data?.items.length === 0 ? "No divisions yet." : undefined}</PlayStatus>
      {!!page.error && <PlayError onRetry={page.retry}>We couldn't load divisions.</PlayError>}
      {page.data?.items.map((item) => <Card key={item.id}><PlayColumn><Text variant="subheading">{item.name}</Text>
        {eligible && <Button variant="secondary" accessibilityLabel={`View standings for ${item.name}`}
          onPress={() => onDivision(item)}>View standings</Button>}
      </PlayColumn></Card>)}
      <MoreResults page={page} />
      {eligible && <LeagueEnrollment token={token} userId={userId} leagueId={league.id} divisions={page.data?.items ?? []} onRestricted={onRestricted} />}
    </>}
  </PlayColumn>;
}

export function LeaguesScreen({ token, userId, eligible, revision, onBack, onRestricted, active }: {
  token: string; userId: string; eligible: boolean; revision: number; onBack: () => void; onRestricted: () => void; active: boolean;
}) {
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [filters, setFilters] = useState<{ city?: string; state?: string }>({});
  const [league, setLeague] = useState<League>();
  const [division, setDivision] = useState<LeagueDivision>();
  const read = useCallback((cursor?: string) => listLeagues(token, { ...filters, cursor }), [token, filters]);
  const page = usePlayPage<League, Page<League>>(read);
  const doClear = () => { setCity(""); setState(""); setFilters({}); };
  const back = useCallback(() => {
    if (division && eligible) setDivision(undefined);
    else if (league) { setDivision(undefined); setLeague(undefined); }
    else onBack();
  }, [division, eligible, league, onBack]);
  useEffect(() => {
    if (!active || Platform.OS !== "android") return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => listener.remove();
  }, [active, back]);
  if (league) return <LeagueDetails token={token} userId={userId} league={league} eligible={eligible} revision={revision}
    onBack={back} onRestricted={onRestricted} active={active} division={division} onDivision={setDivision} />;
  return <PlayColumn>
    <RouteHeading active={active}>Leagues</RouteHeading>
    <Button variant="ghost" onPress={back}>Back to Play</Button>
    <Input label="City" value={city} onChangeText={setCity} />
    <Input label="State" value={state} onChangeText={setState} />
    <Button onPress={() => setFilters({ city: city.trim() || undefined, state: state.trim() || undefined })}>Find leagues</Button>
    <PlayStatus>{page.loading ? "Loading leagues…" : page.data?.items.length === 0 ? "No leagues match these filters." : undefined}</PlayStatus>
    {!!page.error && <PlayError onRetry={page.retry}>{code(page.error) === "VALIDATION_ERROR" ? "Check the city and state filters and try again." : "We couldn't load leagues."}</PlayError>}
    {(city !== "" || state !== "" || page.data?.items.length === 0) && <Button variant="ghost" onPress={doClear}>Clear filters</Button>}
    {page.data?.items.map((item) => <Card key={item.id}><PlayColumn>
      <LeagueSummary league={item} />
      <Button variant="secondary" accessibilityLabel={`View league: ${item.name}`} onPress={() => setLeague(item)}>View league</Button>
    </PlayColumn></Card>)}
    <MoreResults page={page} />
  </PlayColumn>;
}
