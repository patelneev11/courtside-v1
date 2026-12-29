"use client";

import { Button, Input, Text } from "@courtside/ui/web";
import { useState, type FormEvent } from "react";
import { api, type LeaderboardQuery, type LeaderboardVisibility } from "@/lib/api";
import { collect, Feedback, Panel, SelectField, useResource } from "./Phase2";
import { errorCode, PlayNotice, PlayTable, PlayTabs, usePlayWrite } from "./PlayShared";

type Eligibility = { data: unknown; error: unknown; loading: boolean; retry: () => void };

export function PlayLeaderboards({ restricted, eligibility }: { restricted: boolean; eligibility: Eligibility }) {
  const [tab, setTab] = useState("city");
  const [revision, setRevision] = useState(0);
  return <>
    <Text variant="heading">Leaderboards</Text>
    <Text>Players are ranked by Courtside Singles Elo, highest first, from verified singles results. Ratings are rounded for display only.</Text>
    <Panel>
      <Text variant="subheading">Leaderboard privacy</Text>
      {restricted ? <Text>Your activity is private.</Text> :
        eligibility.data ? <Visibility onChange={() => setRevision((previous) => previous + 1)} /> :
          <PlayNotice resource={eligibility} loading="Checking eligibility…" error="We couldn’t check your eligibility." />}
    </Panel>
    <PlayTabs label="Leaderboard scope" value={tab} onChange={setTab} tabs={[
      { id: "city", label: "City", content: <CityLeaderboard revision={revision} /> },
      { id: "club", label: "Club", content: <ClubLeaderboard revision={revision} /> },
      { id: "court", label: "Court", content: <CourtLeaderboard revision={revision} /> },
    ]} />
  </>;
}

function Visibility({ onChange }: { onChange: () => void }) {
  const initial = useResource(api.leaderboardVisibility, "leaderboard-visibility");
  const [updated, setUpdated] = useState<LeaderboardVisibility>();
  const [refused, setRefused] = useState(false);
  const [feedback, setFeedback] = useState<{ error?: string; status?: string }>({});
  const write = usePlayWrite();
  const current = updated ?? initial.data;

  async function toggle(visible: boolean) {
    setFeedback({});
    try {
      const next = await write.run(String(visible), (key) => api.setLeaderboardVisibility({ visible }, key));
      if (!next) return;
      setUpdated(next);
      setFeedback({ status: next.visible ? "You’re visible on leaderboards." : "Your activity is private." });
      onChange();
    } catch (failure) {
      const code = errorCode(failure);
      if (code === "AGE_INELIGIBLE" || code === "MINOR_LEADERBOARD_RESTRICTED") {
        setRefused(true);
        setFeedback({ error: "This account isn’t eligible to appear on leaderboards." });
      } else {
        setFeedback({ error: "We couldn’t update your leaderboard visibility. Try again." });
        if (!visible) onChange();
      }
    }
  }

  return <>
    <PlayNotice resource={initial} loading="Loading leaderboard visibility…" error="We couldn’t load your leaderboard visibility." />
    {refused ? <Text>Your activity is private.</Text> : current && <label className="cs-row cs-check">
      <input type="checkbox" checked={current.visible} disabled={write.busy}
        onChange={(event) => void toggle(event.target.checked)} /> Show me on leaderboards
    </label>}
    <Feedback loading={write.busy ? "Saving visibility" : undefined} {...feedback} />
  </>;
}

function CityLeaderboard({ revision }: { revision: number }) {
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [scope, setScope] = useState<{ city: string; state: string }>();
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!city.trim() || !state.trim()) return;
    setScope({ city: city.trim(), state: state.trim() });
  }
  return <>
    <Panel><form className="cs-stack" onSubmit={search} aria-label="City leaderboard scope">
      <div className="cs-grid">
        <Input label="City" value={city} onChangeText={setCity} required />
        <Input label="State" value={state} onChangeText={setState} required />
      </div>
      <div className="cs-cta"><Button type="submit" disabled={!city.trim() || !state.trim()}>View city rankings</Button></div>
    </form></Panel>
    <Rankings query={scope} name={scope && `${scope.city}, ${scope.state}`} revision={revision} />
  </>;
}

function useClubChoice() {
  const clubs = useResource(() => collect((cursor) => api.clubs({ cursor })), "leaderboard-clubs");
  const [id, setId] = useState("");
  const club = clubs.data?.find((item) => item.id === id);
  const picker = <>
    <PlayNotice resource={clubs} loading="Loading clubs…" error="We couldn’t load clubs." />
    {clubs.data && <SelectField label="Club" value={id} onChange={setId}
      options={[["", "Choose a club"], ...clubs.data.map(({ id, name }) => [id, name] as const)]} />}
  </>;
  return { club, picker };
}

function ClubLeaderboard({ revision }: { revision: number }) {
  const { club, picker } = useClubChoice();
  return <>
    <Panel>{picker}</Panel>
    <Rankings query={club && { clubId: club.id }} name={club?.name} revision={revision} />
  </>;
}

function CourtLeaderboard({ revision }: { revision: number }) {
  const { club, picker } = useClubChoice();
  const [courtName, setCourtName] = useState("");
  const [scope, setScope] = useState<{ clubId: string; courtName: string }>();
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (club && courtName.trim()) setScope({ clubId: club.id, courtName: courtName.trim() });
  }
  const current = scope && scope.clubId === club?.id ? scope : undefined;
  return <>
    <Panel><form className="cs-stack" onSubmit={search} aria-label="Court leaderboard scope">
      {picker}
      <Input label="Court name" value={courtName} onChangeText={setCourtName}
        helperText="As shown in the club’s court availability." required />
      <div className="cs-cta"><Button type="submit" disabled={!club || !courtName.trim()}>View court rankings</Button></div>
    </form></Panel>
    <Rankings query={current} name={current && `${club!.name}, ${current.courtName}`} revision={revision} />
  </>;
}

function Rankings({ query, name, revision }: { query?: LeaderboardQuery; name?: string; revision: number }) {
  const rankings = useResource(() => collect((cursor) => api.leaderboards({ ...query!, cursor })), query ? JSON.stringify([query, revision]) : null);
  if (!query) return <Text>Choose a city, club or court.</Text>;
  return <Panel>
    <Text variant="subheading">{name} rankings</Text>
    <PlayNotice resource={rankings} loading="Loading rankings…" error={errorCode(rankings.error) === "LEADERBOARD_SCOPE_NOT_FOUND" ? "This ranking is unavailable." : "We couldn’t load rankings."}
      status={rankings.data && `${name}: ${rankings.data.length} ranked players.`} />
    {rankings.data?.length === 0 && <Text>No verified results for {name} yet.</Text>}
    {!!rankings.data?.length && <PlayTable label={`${name} leaderboard`} headers={["Rank", "Player", "Courtside Elo"]}
      rows={rankings.data.map(({ rank, displayName, courtsideRating }, index) => ({
        key: String(index), cells: [rank, displayName, <Text key="rating" variant="metric"><span className="cs-metric-pop">{Math.round(courtsideRating)}</span></Text>],
      }))} />}
  </Panel>;
}
