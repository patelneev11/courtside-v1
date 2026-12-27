import { useCallback, useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { Alert, Badge, Button, Card, Input, Text } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import { getCoach, listCoaches, getCoachAvailability, type LessonSlot, type PublicCoach } from "../api/bookings";
import { ApiError } from "../api/client";
import { useBookingPage } from "./booking-discovery";
import { courtDate, courtTime, dateWindow, money, today, type BookingChoice } from "./court-format";
import { RouteHeading } from "./RouteHeading";
import { useStatusAnnouncement } from "./status-announcement";

const name = (coach: PublicCoach) => coach.displayName ?? "Coach";
const location = (coach: PublicCoach) => [coach.homeCity, coach.homeState].filter(Boolean).join(", ");
const rate = (coach: PublicCoach) => coach.hourlyRateCents === null ? "" : `From ${money(coach.hourlyRateCents, "USD")}/hr`;

type Props = {
  token: string; canBook: boolean; isMinor: boolean; onSelect: (choice: BookingChoice) => void; onBrowseClasses: () => void;
};

function CoachDetail({ token, canBook, isMinor, onSelect, onBrowseClasses, userId, onBack }: Props & {
  userId: string; onBack: () => void;
}) {
  const [coach, setCoach] = useState<PublicCoach>();
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [date, setDate] = useState(today);
  const [day, setDay] = useState(date);
  const [dateError, setDateError] = useState(false);
  const [selected, setSelected] = useState<LessonSlot>();
  const [zone, setZone] = useState("UTC");
  useEffect(() => {
    let active = true;
    void getCoach(token, userId).then((result) => { if (active) setCoach(result); }, (cause: unknown) => {
      if (active) setError(cause instanceof ApiError ? cause.code : "REQUEST_FAILED");
    });
    return () => { active = false; };
  }, [revision, token, userId]);
  const load = useCallback(async (cursor?: string) => {
    if (!coach || isMinor) return { items: [], nextCursor: null };
    const window = dateWindow(day, zone);
    if (!window) return { items: [], nextCursor: null };
    const result = await getCoachAvailability(token, coach.userId, { ...window, cursor });
    setZone(result.timezone);
    return result;
  }, [coach, day, isMinor, token, zone]);
  const slots = useBookingPage(load);
  const slotLabel = (slot: LessonSlot) => `${courtTime(slot.startsAt, zone)} · ${money(slot.priceCents, slot.currency)}`;
  return (
    <View style={{ gap: spacing.md }}>
      <Button variant="ghost" onPress={onBack}>Back to coaches</Button>
      {error ? <>
        <Alert variant="error">{error === "COACH_NOT_FOUND" ? "This coach is no longer available." : "We couldn't load this coach. Try again."}</Alert>
        {error !== "COACH_NOT_FOUND" && <Button onPress={() => { setError(undefined); setRevision((value) => value + 1); }}>Retry profile</Button>}
      </> : !coach ? <Text>Loading profile…</Text> : <>
        <RouteHeading>{name(coach)}</RouteHeading>
        {!!location(coach) && <Text>{location(coach)}</Text>}
        {!!rate(coach) && <Text>{rate(coach)}</Text>}
        {!!coach.certifications.length && <Text>{coach.certifications.join(", ")}</Text>}
        {!!coach.playingBackground && <><Text variant="subheading">Playing background</Text><Text>{coach.playingBackground}</Text></>}
        {!!coach.bio && <><Text variant="subheading">About</Text><Text>{coach.bio}</Text></>}
        {isMinor ? <>
          <Alert variant="info">Players under 18 can't book one-on-one lessons. Choose a class instead.</Alert>
          <Button variant="secondary" onPress={onBrowseClasses}>Browse classes</Button>
        </> : <>
        <Text variant="heading">Available lesson times</Text>
        <Input label="Lesson date (YYYY-MM-DD)" value={date} onChangeText={setDate} error={dateError ? "Enter a valid date." : undefined} />
        <Button variant="secondary" disabled={slots.busy} onPress={() => {
          if (!dateWindow(date, zone)) { setDateError(true); return; }
          setDateError(false); setDay(date); setSelected(undefined); slots.retry();
        }}>Find lesson times</Button>
        {slots.error ? <>
          <Alert variant="error">We couldn't load lesson times. Try again.</Alert>
          <Button onPress={slots.retry}>Retry lesson times</Button>
        </> : !slots.page ? <Text>Loading lesson times…</Text> : slots.page.items.length === 0 ? (
          <Text>No lesson times open. Check back later.</Text>
        ) : <>
          <Text variant="subheading">{courtDate(dateWindow(day, zone)?.startsAt ?? day, zone)}</Text>
          {slots.page.items.map((slot) => <Button key={slot.slotRef} variant={slot === selected ? "primary" : "secondary"}
            accessibilityLabel={`${slotLabel(slot)}${slot === selected ? " · Selected" : ""}, ${name(coach)}, ${courtDate(slot.startsAt, zone)}, ${slot.durationMinutes} minutes`}
            onPress={() => setSelected(slot)}>
            {`${slotLabel(slot)}${slot === selected ? " · Selected" : ""}`}
          </Button>)}
          {slots.page.nextCursor && <Button loading={slots.busy} onPress={() => { void slots.more(); }}>More lesson times</Button>}
        </>}
        {selected && <Text>Quoted lesson price: {money(selected.priceCents, selected.currency)}</Text>}
        {canBook ? <Button disabled={!selected} onPress={() => { if (selected) onSelect({
            item: { kind: "lesson", coachUserId: coach.userId, slotRef: selected.slotRef, startsAt: selected.startsAt, endsAt: selected.endsAt },
            title: name(coach), description: "One-on-one lesson", time: { ...selected, timezone: zone }, quote: selected,
          }); }}>Book lesson</Button> : <Alert variant="info">This booking is only available to player accounts.</Alert>}
        </>}
      </>}
    </View>
  );
}

export function CoachDiscovery({ homeCity, homeState, onCoach, coachId, ...props }: Props & {
  homeCity?: string | null; homeState?: string | null; coachId?: string; onCoach: (id?: string) => void;
}) {
  const [city, setCity] = useState(homeCity ?? "");
  const [state, setState] = useState(homeState ?? "");
  const [query, setQuery] = useState({ city: city.trim(), state: state.trim() });
  const load = useCallback((cursor?: string) => listCoaches(props.token, {
    city: query.city || undefined, state: query.state || undefined, cursor,
  }), [props.token, query]);
  const list = useBookingPage(load);
  const count = list.page?.items.length;
  const resultCount = count === undefined ? undefined : `${count} ${count === 1 ? "coach" : "coaches"} found`;
  useStatusAnnouncement(coachId ? undefined : resultCount);
  return (
    <View style={{ gap: spacing.md }}>
      <View style={{ gap: spacing.md, display: coachId ? "none" : "flex" }}>
        <Card>
          <View style={{ gap: spacing.sm }}>
            <Input label="City" value={city} onChangeText={setCity} />
            <Input label="State" value={state} onChangeText={setState} />
            <Button disabled={list.busy} onPress={() => { list.retry(); setQuery({ city: city.trim(), state: state.trim() }); }}>Find coaches</Button>
            <Button variant="ghost" disabled={list.busy} onPress={() => { setCity(""); setState(""); list.retry(); setQuery({ city: "", state: "" }); }}>Clear filters</Button>
          </View>
        </Card>
        {list.error ? <>
          <Alert variant="error">We couldn't load coaches. Try again.</Alert><Button onPress={list.retry}>Retry coaches</Button>
        </> : !list.page ? <Text>Loading coaches…</Text> : list.page.items.length === 0 ? (
          <Text>No coaches found. Try another city or state.</Text>
        ) : <>
          <View accessibilityLiveRegion="polite"><Text>{resultCount}</Text></View>
          {list.page.items.map((coach) => {
            const label = [name(coach), location(coach), rate(coach), ...coach.certifications].filter(Boolean).join(" ");
            return <Pressable key={coach.userId} accessible accessibilityRole="link" onPress={() => onCoach(coach.userId)}
              {...(Platform.OS === "web" ? { onKeyDown: (event: KeyboardEvent) => {
                if (event.key === "Enter") { event.preventDefault(); onCoach(coach.userId); }
              } } : { accessibilityLabel: label })}
              style={{ minHeight: minTouchTarget, minWidth: minTouchTarget }}>
              <Card>
                <View style={{ gap: spacing.sm }}>
                  <Text variant="subheading">{name(coach)}</Text>
                  {!!location(coach) && <Text>{location(coach)}</Text>}
                  {!!rate(coach) && <Text>{rate(coach)}</Text>}
                  {!!coach.certifications.length && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.xs }}>
                    {coach.certifications.map((certification, index) => <Badge key={index}>{certification}</Badge>)}
                  </View>}
                </View>
              </Card>
            </Pressable>;
          })}
          {list.page.nextCursor && <Button loading={list.busy} onPress={() => { void list.more(); }}>More coaches</Button>}
        </>}
      </View>
      {coachId && <CoachDetail key={coachId} {...props} userId={coachId} onBack={() => onCoach()} />}
    </View>
  );
}
