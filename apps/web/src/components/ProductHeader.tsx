"use client";

import { Modal } from "@courtside/ui/web";
import { useState } from "react";
import { useAccount } from "./AppShell";
import { Feedback } from "./Phase2";
import { SessionLog } from "./SessionLog";

export function ProductHeader({ title, kicker, onSessionLogged }: {
  title: string; kicker: string; onSessionLogged?: () => void;
}) {
  const player = useAccount()?.roles?.includes("player");
  const [log, setLog] = useState(false);
  const [saved, setSaved] = useState(false);

  return <header className="cs-product-header">
    <div><p className="cs-product-kicker">{kicker}</p><h1>{title}</h1></div>
    {player && <>
      <div className="cs-product-tools">
        <form role="search" aria-label="Public courts" action="/public-courts">
          <input name="q" aria-label="Search public courts" placeholder="Search public courts" type="search" maxLength={120} />
        </form>
        <button type="button" className="cs-product-button" onClick={() => { setLog(true); setSaved(false); }}>Log session</button>
      </div>
      {saved && <Feedback status="Session logged." />}
      {log && <Modal open title="Session activity" onClose={() => setLog(false)}>
        <SessionLog onClose={() => setLog(false)} onSaved={() => {
          setLog(false); setSaved(true); onSessionLogged?.();
        }} />
      </Modal>}
    </>}
  </header>;
}
