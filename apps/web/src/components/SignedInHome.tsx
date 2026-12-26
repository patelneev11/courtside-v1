"use client";

import { Alert, Button, Card, Text } from "@courtside/ui/web";
import { spacing } from "@courtside/ui/tokens";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { hasSession } from "@/lib/auth";
import { ErrorAlert, Screen } from "./Screen";

export function SignedInHome() {
  const router = useRouter();
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    hasSession().then(
      (signedIn) => (signedIn ? setStatus("ready") : router.replace("/sign-in")),
      () => setStatus("error"),
    );
  }, [attempt, router]);

  return (
    <Screen title="Your account" body="Courtside features are not available yet.">
      <Card>
        <div style={{ display: "grid", gap: spacing.lg }}>
          <div role="status">
            {status === "loading" && <Text>Loading…</Text>}
            {status === "ready" && <Alert variant="success">You’re signed in.</Alert>}
          </div>
          <ErrorAlert message={status === "error" ? "We couldn’t load your account. Try again." : undefined} />
          {status === "error" && (
            <Button size="lg" onPress={() => { setStatus("loading"); setAttempt(attempt + 1); }}>Try again</Button>
          )}
        </div>
      </Card>
    </Screen>
  );
}
