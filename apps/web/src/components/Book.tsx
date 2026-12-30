"use client";

import Link from "next/link";
import { useRef, useState, type KeyboardEvent } from "react";
import { api } from "@/lib/api";
import { useAccount } from "./AppShell";
import { Classes } from "./Classes";
import { CoachDirectory } from "./Coaches";
import { Courts } from "./Courts";
import { optionalProfile, useResource } from "./Phase2";
import { ProductHeader } from "./ProductHeader";

const tabs = ["Courts", "Coaches", "Classes"] as const;
type Tab = typeof tabs[number];

export function Book({ initialTab = "Courts", coachFilters }: { initialTab?: Tab; coachFilters?: { city: string; state: string } }) {
  const account = useAccount();
  const profile = useResource(() => optionalProfile(api.player), account?.roles.includes("player") ? account.id : null);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [visited, setVisited] = useState<Tab[]>([initialTab]);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  function activate(next: Tab) {
    setTab(next);
    setVisited((previous) => previous.includes(next) ? previous : [...previous, next]);
  }

  function switchByKey(event: KeyboardEvent, index: number) {
    let target: number;
    switch (event.key) {
      case "ArrowLeft": target = (index + tabs.length - 1) % tabs.length; break;
      case "ArrowRight": target = (index + 1) % tabs.length; break;
      case "Home": target = 0; break;
      case "End": target = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons.current[target]?.focus();
    activate(tabs[target]);
  }

  return <>
    <ProductHeader title="Book" kicker="Courts, coaches and classes" />
    <div className="cs-row cs-between">
      <div className="cs-row">
        {account?.roles.includes("player") && <Link className="cs-link cs-action" href="/public-courts">Chicago public courts</Link>}
        <Link className="cs-link cs-action" href="/bookings">My bookings</Link>
      </div>
    </div>
    <div role="tablist" aria-label="Booking type" className="cs-row cs-tabs">
      {tabs.map((item, index) => <button key={item} id={`book-tab-${item}`} type="button" role="tab"
        aria-controls={`book-panel-${item}`} aria-selected={tab === item} tabIndex={tab === item ? 0 : -1}
        ref={(node) => { buttons.current[index] = node; }} onClick={() => activate(item)}
        onKeyDown={(event) => switchByKey(event, index)}>{item}</button>)}
    </div>
    {tabs.map((item) => <section key={item} className="cs-stack" hidden={tab !== item} style={tab === item ? undefined : { display: "none" }} tabIndex={0}
      role="tabpanel" id={`book-panel-${item}`} aria-labelledby={`book-tab-${item}`}>
      {visited.includes(item) && (item === "Classes" ? <Classes /> : profile.loading ? <div role="status">Loading search preferences…</div> :
        item === "Courts" ? <Courts city={profile.data?.homeCity ?? undefined} state={profile.data?.homeState ?? undefined} /> :
          <CoachDirectory city={coachFilters?.city ?? profile.data?.homeCity ?? undefined} state={coachFilters?.state ?? profile.data?.homeState ?? undefined} />)}
    </section>)}
  </>;
}
