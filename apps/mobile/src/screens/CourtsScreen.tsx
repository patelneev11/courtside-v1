import { useCallback, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Button, Input, Pill, Text, useTheme } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { listCities, listCourts, type City, type PublicCourt } from "../api/public-courts";
import { listLeaderboard, listRatingHistory } from "../api/ratings";
import { Card, useCardStyle } from "../design/glass";
import { Shimmer } from "../design/motion";
import { CityMap } from "./courts/CityMap";
import { CourtDetail } from "./courts/CourtDetail";
import { availability, badges, courtCount, matchesCourt, matchesPlayer, playstyles, words, type CourtFilters, type PlayerFilters } from "./courts/court-facts";
import { code, usePlayRead } from "./play-data";
import { PlayError } from "./PlayControls";
import { RouteHeading } from "./RouteHeading";

const pageSize = 12;

function HittingPartners({ token, ownName, players }: { token: string; ownName?: string; players: PlayerFilters }) {
  const read = useCallback(async () => {
    const [mine, board] = await Promise.all([
      listRatingHistory(token, { limit: 1 }),
      listLeaderboard(token, { city: "Chicago", state: "IL" }, { limit: 100 }).catch((cause: unknown) => {
        if (code(cause) === "LEADERBOARD_SCOPE_NOT_FOUND") return { items: [] };
        throw cause;
      }),
    ]);
    const gap = (rating: number) => Math.abs(rating - mine.courtsideRating);
    return board.items.filter((item) => item.displayName !== ownName)
      .sort((a, b) => gap(a.courtsideRating) - gap(b.courtsideRating));
  }, [token, ownName]);
  const partners = usePlayRead(read);
  const shown = partners.data?.filter((player) => matchesPlayer(player, players)).slice(0, 3);
  return (
    <Card>
      <View style={{ gap: spacing.md }}>
        <Text variant="subheading">Hitting partners near your Elo</Text>
        {partners.loading ? <Text>Loading players…</Text>
          : partners.error || !partners.data ? <PlayError onRetry={partners.retry}>We couldn't load players.</PlayError>
            : shown!.length ? shown!.map((player) => <View key={`${player.rank}-${player.displayName}`}
              style={{ flexDirection: "row", justifyContent: "space-between", gap: spacing.md }}>
              <Text variant="label">{player.displayName}</Text>
              <Text variant="metric">{Math.round(player.courtsideRating)}</Text>
            </View>) : <Text>{!partners.data.length ? "No ranked Chicago players yet."
              : players.playstyle || players.utr.trim() ? "Playstyle and UTR aren't shared on this server yet." : "No ranked players match that Elo."}</Text>}
        <Text variant="caption">From players who chose to appear on Chicago leaderboards. Playstyle matching and invites aren't available yet.</Text>
      </View>
    </Card>
  );
}

const courtChips: { label: string; key: keyof CourtFilters; value: string | boolean }[] = [
  { label: "Open now", key: "open", value: "open" }, { label: "Full", key: "open", value: "full" },
  { label: "Hard", key: "surface", value: "hard" }, { label: "Clay", key: "surface", value: "clay" },
  { label: "Grass", key: "surface", value: "grass" }, { label: "Indoor", key: "indoor", value: true },
  { label: "Lights", key: "lit", value: true }, { label: "Dry", key: "condition", value: "dry" },
  { label: "Damp", key: "condition", value: "damp" }, { label: "Wet", key: "condition", value: "wet" },
];

function CourtList({ token, city, live, eligible, players, onPlayers }: {
  token: string; city: City; live: boolean; eligible: boolean; players: PlayerFilters; onPlayers: (value: PlayerFilters) => void;
}) {
  const theme = useTheme();
  const card = useCardStyle();
  const read = useCallback(() => listCourts(token, city.citySlug, live), [token, city.citySlug, live]);
  const courts = usePlayRead(read);
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(pageSize);
  const [selectedId, setSelectedId] = useState<string>();
  const [filters, setFilters] = useState<CourtFilters>({});
  const query = search.trim().toLowerCase();
  const visible = (court: PublicCourt, text: string, chosen: CourtFilters) =>
    `${court.parkName} ${court.neighborhood ?? ""}`.toLowerCase().includes(text) && matchesCourt(court, chosen);
  const matches = courts.data?.filter((court) => visible(court, query, filters)) ?? [];
  // A check-in can move the open park out of the filters; it stays open until the player changes them.
  const selected = courts.data?.find((court) => court.id === selectedId);

  function narrow(text: string, chosen: CourtFilters) {
    if (selected && !visible(selected, text.trim().toLowerCase(), chosen)) setSelectedId(undefined);
    setSearch(text);
    setFilters(chosen);
    setShown(pageSize);
  }

  if (courts.loading) return <Shimmer label="Loading courts" rows={5} />;
  if (courts.error || !courts.data) return <PlayError onRetry={courts.retry}>Couldn't load courts.</PlayError>;
  return (
    <View style={{ gap: spacing.lg }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }} accessibilityLabel="Court filters">
        {courtChips.map(({ label, key, value }) => <Pill key={label} selected={filters[key] === value} accessibilityLabel={`Show: ${label}`}
          onPress={() => narrow(search, { ...filters, [key]: filters[key] === value ? undefined : value })}>{label}</Pill>)}
      </ScrollView>
      {city.citySlug === "chicago" && <CityMap courts={matches} selected={selected} onSelect={setSelectedId} />}
      <Text variant="label">{matches.reduce((sum, court) => sum + court.courtCount, 0)} courts in {matches.length} parks</Text>
      {!live && <Text variant="caption">This server doesn't report capacity, surface or conditions yet, so those filters have nothing to show.</Text>}
      <Input label="Search by park or neighborhood" value={search} onChangeText={(value) => narrow(value, filters)} />
      {eligible && <View style={{ gap: spacing.sm }}>
        <Text variant="subheading">Match players</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }} accessibilityLabel="Playstyle">
          {playstyles.map((style) => <Pill key={style} selected={players.playstyle === style} accessibilityLabel={`Playstyle: ${words(style)}`}
            onPress={() => onPlayers({ ...players, playstyle: players.playstyle === style ? undefined : style })}>{words(style)}</Pill>)}
        </ScrollView>
        <Input label="Near UTR (±1)" value={players.utr} onChangeText={(utr) => onPlayers({ ...players, utr })} />
        <Input label="Near Elo (±150)" value={players.elo} onChangeText={(elo) => onPlayers({ ...players, elo })} />
        <Text variant="caption">{live ? "Pick a park to see its players." : "Filters the hitting partners below."}</Text>
      </View>}
      {selected && <CourtDetail key={selected.id} token={token} court={selected} live={live} eligible={eligible}
        players={players} onClose={() => setSelectedId(undefined)}
        onStatus={(liveStatus) => courts.replace(courts.data!.map((court) => court.id === selected.id ? { ...court, liveStatus } : court))} />}
      {!matches.length && <>
        <Text>No courts match that search.</Text>
        <Button variant="secondary" onPress={() => { setSearch(""); setFilters({}); }}>Clear search and filters</Button>
      </>}
      <View style={{ gap: spacing.sm }}>
        {matches.slice(0, shown).map((court) => {
          const status = !live ? undefined : availability(court).label ?? "No recent check-ins";
          const details = [court.neighborhood, ...badges(court), status].filter(Boolean).join(" · ");
          return <Pressable key={court.id} accessibilityRole="button"
            accessibilityLabel={[court.parkName, courtCount(court.courtCount), details].filter(Boolean).join(", ")}
            accessibilityState={{ selected: court.id === selectedId }} onPress={() => setSelectedId(court.id)}
            style={({ pressed }) => [card, { minHeight: 56, paddingVertical: spacing.sm, paddingHorizontal: spacing.lg, flexDirection: "row", alignItems: "center", gap: spacing.md },
              (pressed || court.id === selectedId) && { borderColor: theme.primary }, pressed && { transform: [{ scale: 0.98 }] }]}>
            <View style={{ flex: 1 }}>
              <Text variant="label">{court.parkName}</Text>
              {!!details && <Text variant="caption">{details}</Text>}
            </View>
            <Text variant="caption">{courtCount(court.courtCount)}</Text>
          </Pressable>;
        })}
      </View>
      {matches.length > shown && <Button variant="secondary" onPress={() => setShown(shown + pageSize)}>Show more parks</Button>}
      <Text variant="caption">{live ? "Park facts come from the Courtside directory." : "Court locations: City of Chicago Data Portal."} Check posted park rules before you play.</Text>
    </View>
  );
}

export function CourtsScreen({ token, eligible, ownName, onBookClub }: {
  token: string; eligible: boolean; ownName?: string; onBookClub: () => void;
}) {
  const read = useCallback(() => listCities(token), [token]);
  const cities = usePlayRead(read);
  const [slug, setSlug] = useState("chicago");
  const [players, setPlayers] = useState<PlayerFilters>({ utr: "", elo: "" });
  const city = cities.data?.items.find((item) => item.citySlug === slug);
  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Public Courts</RouteHeading>
      {cities.loading ? <Text>Loading cities…</Text>
        : cities.error || !cities.data ? <PlayError onRetry={cities.retry}>Couldn't load courts.</PlayError>
          : <>
            <View accessibilityLabel="City" style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
              {cities.data.items.map((item) => <Pill key={item.citySlug} selected={item.citySlug === slug} onPress={() => setSlug(item.citySlug)}
                accessibilityLabel={`${item.city}${item.cityStatus === "active" ? ", live" : ", coming soon"}`}>{item.city}</Pill>)}
            </View>
            {city?.cityStatus === "active" ? <>
              <CourtList key={city.citySlug} token={token} city={city} live={cities.data.live} eligible={eligible}
                players={players} onPlayers={setPlayers} />
              {!cities.data.live && eligible && <HittingPartners token={token} ownName={ownName} players={players} />}
            </> : <Text>{city?.city} public courts are coming soon. Chicago is live now.</Text>}
          </>}
      <Button variant="ghost" onPress={onBookClub}>Reserve a club court instead</Button>
    </View>
  );
}
