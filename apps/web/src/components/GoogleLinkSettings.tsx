"use client";

import { Button, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useState } from "react";
import { startGoogleLink } from "@/lib/auth";
import { useAccount } from "./AppShell";
import { Feedback, Panel } from "./Phase2";
import { ProductHeader } from "./ProductHeader";

export function GoogleLinkSettings({ returnTo, alreadyLinked }: { returnTo: string; alreadyLinked: boolean }) {
  const account = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(alreadyLinked ? "This Google account is already linked to another Courtside account." : "");
  if (!account) return null;

  async function linkGoogle() {
    setBusy(true);
    setError("");
    try { await startGoogleLink(returnTo); }
    catch {
      setError("Google linking couldn’t start. Try again or continue to Courtside.");
      setBusy(false);
    }
  }

  return <>
    <ProductHeader title="Account settings" kicker="Sign-in methods" />
    <Panel>
      <Text variant="heading">Google sign-in</Text>
      <Text>Link a Google account to your existing Courtside account.</Text>
      <div className="cs-cta">
        <Button variant="secondary" loading={busy} onPress={linkGoogle}>Link Google</Button>
        <Link className="cs-link" href={returnTo}>Continue to Courtside</Link>
      </div>
      <Feedback loading={busy ? "Opening Google…" : undefined} error={error} />
    </Panel>
  </>;
}
