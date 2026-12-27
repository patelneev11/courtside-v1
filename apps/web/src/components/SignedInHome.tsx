"use client";

import { Alert, Text } from "@courtside/ui/web";
import { AppShell, useAccount } from "./AppShell";
import { Panel } from "./Phase2";

export function SignedInHome() {
  return <AppShell><HomeDashboard /></AppShell>;
}

function HomeDashboard() {
  const account = useAccount();
  return <>
    <Text variant="display">Home</Text>
    <Panel>
      <Text variant="heading">{account?.name ? `Welcome, ${account.name}` : "Welcome to Courtside"}</Text>
      <Alert variant="success">You’re signed in.</Alert>
      <Text>Use the main navigation to book, manage your profile, or open your tennis dashboard.</Text>
    </Panel>
  </>;
}
