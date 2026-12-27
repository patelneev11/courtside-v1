import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { Alert, Badge, Button, Card, Input, Text, useTheme } from "@courtside/ui/native";
import { radii, spacing } from "@courtside/ui/tokens";
import { getClubAvailability, listClubs, type Club, type CourtSlot, type Page } from "../api/bookings";
import type { OwnerProfile } from "./profile-data";
import { courtTime, dateWindow, money, today, type CourtSelection } from "./court-format";
import { Choices } from "./ProfileForm";
import { useStatusAnnouncement } from "./status-announcement";

const dayparts = [["any", "Any time"], ["morning", "Morning"], ["afternoon", "Afternoon"], ["evening", "Evening"]] as const;
type Daypart = typeof dayparts[number][0];

function visibleSlot(slot: CourtSlot, daypart: Daypart) {
  if (daypart === "any") return true;
  const hour = Number(new Intl.DateTimeFormat("en-GB", {
    timeZone: slot.timezone, hour: "numeric", hourCycle: "h23",
  }).format(new Date(slot.startsAt)));
  return daypart === "morning" ? hour < 12 : daypart === "afternoon" ? hour >= 12 && hour < 17 : hour >= 17;
}

function ClubTimes({ club, token, date, daypart, onSelect }: {
  club: Club; token: string; date: string; daypart: Daypart; onSelect: (selection: CourtSelection) => void;
}) {
  const [page, setPage] = useState<Page<CourtSlot>>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    if (club.bookingMode !== "integrated") return;
    let active = true;
    const window = dateWindow(date, club.timezone);
    if (window) {
      getClubAvailability(token, club.id, window).then(
        (result) => { if (active) setPage(result); }, () => { if (active) setError(true); },
      );
    }
    return () => { active = false; };
  }, [club, token, date, attempt]);

  async function loadMore() {
    const window = dateWindow(date, club.timezone);
    if (!window || !page?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(false);
    try {
      const result = await getClubAvailability(token, club.id, { ...window, cursor: page.nextCursor });
      setPage({ items: [...page.items, ...result.items], nextCursor: result.nextCursor });
    } catch {
      setError(true);
    } finally {
      setLoadingMore(false);
    }
  }

  async function openClub() {
    setError(false);
    try {
      if (!club.externalBookingUrl || !/^https:\/\/[^\s\\/]+/i.test(club.externalBookingUrl)) throw new Error();
      await Linking.openURL(club.externalBookingUrl);
    } catch {
      setError(true);
    }
  }

  const slots = page?.items.filter((slot) => visibleSlot(slot, daypart));
  return (
    <Card>
      <View style={{ gap: spacing.sm }}>
        <Text variant="heading">{club.name}</Text>
        <Text>{club.city}, {club.state}</Text>
        {club.bookingMode === "external_link" ? (
          <>
            <Badge>Books on club site</Badge>
            <Button variant="secondary" onPress={() => { void openClub(); }}>Book on {club.name} site</Button>
            <Text>Courtside doesn't take payment or confirm this booking.</Text>
            {error && <Alert variant="error">We couldn't open the club site. Try again.</Alert>}
          </>
        ) : (
          <>
            {error && <>
              <Alert variant="error">Live times unavailable for {club.name}.</Alert>
              <Button variant="secondary" accessibilityLabel={`Retry ${club.name}`} onPress={() => {
                if (page?.nextCursor) void loadMore();
                else { setError(false); setAttempt((value) => value + 1); }
              }}>Retry</Button>
            </>}
            {!error && !slots && <Text>Checking availability…</Text>}
            {slots?.length === 0 && <Text>No court times match these filters.</Text>}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
              {slots?.map((slot) => {
                const time = courtTime(slot.startsAt, slot.timezone);
                const price = money(slot.priceCents, slot.currency);
                return <Button key={slot.slotRef} variant="secondary"
                  accessibilityLabel={`${time} · ${price}, ${slot.courtName}, ${club.name}`}
                  onPress={() => onSelect({ club, slot })}>{time} · {price}</Button>;
              })}
            </View>
            {page?.nextCursor && !error && <Button variant="ghost" loading={loadingMore} onPress={() => { void loadMore(); }}>More court times</Button>}
          </>
        )}
      </View>
    </Card>
  );
}

export function CourtDiscovery({ token, profile, onSelect, refresh }: {
  token: string; profile?: OwnerProfile | null; onSelect: (selection: CourtSelection) => void; refresh: number;
}) {
  const theme = useTheme();
  const zip = profile && "homeZip" in profile ? profile.homeZip : null;
  const initialLocation = [profile?.homeCity, profile?.homeState].filter(Boolean).join(", ") || zip || "";
  const [location, setLocation] = useState(initialLocation);
  const [search, setSearch] = useState({ location: initialLocation, date: today(), revision: 0 });
  const [date, setDate] = useState(search.date);
  const [daypart, setDaypart] = useState<Daypart>("any");
  const [dateError, setDateError] = useState<string>();
  const [result, setResult] = useState<Page<Club>>();
  const [error, setError] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [city, state] = search.location.split(",").map((part) => part.trim());
  const searching = !!city && !/^\d+$/.test(city);

  useEffect(() => {
    if (!searching) return;
    let active = true;
    listClubs(token, { city, state: state || undefined }).then(
      (page) => { if (active) setResult(page); },
      () => { if (active) setError(true); },
    );
    return () => { active = false; };
  }, [token, searching, city, state, search.revision]);

  function apply(nextLocation = location, nextDate = date) {
    if (!dateWindow(nextDate, "UTC")) {
      setDateError("Enter a valid date in YYYY-MM-DD format.");
      return;
    }
    setDateError(undefined);
    setResult(undefined);
    setError(false);
    setSearch((previous) => ({ location: nextLocation.trim(), date: nextDate, revision: previous.revision + 1 }));
  }

  async function loadMore() {
    if (!result?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await listClubs(token, { city, state: state || undefined, cursor: result.nextCursor });
      setResult({ items: [...result.items, ...page.items], nextCursor: page.nextCursor });
    } catch {
      setError(true);
    } finally {
      setLoadingMore(false);
    }
  }

  const clubs = result?.items;
  const count = clubs && `${clubs.length} ${clubs.length === 1 ? "club" : "clubs"} found`;
  useStatusAnnouncement(count);
  return (
    <View style={{ gap: spacing.md }}>
      <Card>
        <View style={{ gap: spacing.sm }}>
          <Input label="Location" value={location} placeholder="City, State" onChangeText={setLocation} />
          <Input label="Date (YYYY-MM-DD)" value={date} onChangeText={setDate} error={dateError} />
          <Choices label="Time of day" choices={dayparts} value={daypart} onChange={setDaypart} />
          <Button disabled={loadingMore} onPress={() => apply()}>Find courts</Button>
        </View>
      </Card>
      {!searching && <Text>{city ? "ZIP search isn't available yet. Enter a city to find courts." : "Enter a city or ZIP to find courts."}</Text>}
      {searching && error && <>
        <Alert variant="error">We couldn't load courts. Try again.</Alert>
        <Button variant="secondary" onPress={() => apply(search.location, search.date)}>Retry courts</Button>
      </>}
      {searching && !error && !clubs && <>
        <View accessibilityLiveRegion="polite"><Text>Loading courts…</Text></View>
        {[0, 1, 2].map((item) => <Card key={item}><View aria-hidden style={{ minHeight: spacing.xxl, backgroundColor: theme.background, borderRadius: radii.control }} /></Card>)}
      </>}
      {clubs && <>
        <View accessibilityLiveRegion="polite"><Text>{count}</Text></View>
        {clubs.length === 0 && <>
          <Text>No courts match. Try another date or a wider radius.</Text>
          <Button variant="ghost" onPress={() => {
            const nextDate = today();
            setLocation(initialLocation); setDate(nextDate); setDaypart("any");
            apply(initialLocation, nextDate);
          }}>Clear filters</Button>
        </>}
        {clubs.map((club) => <ClubTimes key={`${club.id}:${refresh}:${search.revision}`} club={club} token={token} date={search.date} daypart={daypart} onSelect={onSelect} />)}
        {result?.nextCursor && !error && <Button variant="ghost" loading={loadingMore} onPress={() => { void loadMore(); }}>More clubs</Button>}
      </>}
    </View>
  );
}
