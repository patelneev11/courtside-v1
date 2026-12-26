import { useCallback, useState } from "react";
import { Button, Card, Text } from "@courtside/ui/native";
import type { Page } from "../api/bookings";
import { deleteSafetyBlock, listSafetyBlocks, type SafetyBlockSummary } from "../api/safety";
import { code, displayTime, usePlayPage, usePlayWrite } from "./play-data";
import { MoreResults, PlayColumn, PlayError, PlayStatus } from "./PlayControls";

export function BlockedPlayers({ token, revision, onUnblocked }: { token: string; revision: number; onUnblocked: () => void }) {
  const read = useCallback((cursor?: string) => listSafetyBlocks(token, { cursor }), [token]);
  const page = usePlayPage<SafetyBlockSummary, Page<SafetyBlockSummary>>(read, revision);
  const write = usePlayWrite();
  const [removing, setRemoving] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  function unblock(id: string) {
    setNotice(undefined);
    setError(undefined);
    setRemoving(id);
    void write.run(id, async (key) => {
      await deleteSafetyBlock(token, id, key);
      setNotice("Block removed.");
      onUnblocked();
      page.retry();
    }, (cause) => {
      if (code(cause) === "BLOCK_NOT_FOUND") {
        setError("This block is unavailable.");
        page.retry();
      } else setError("We couldn't remove this block. Try again.");
    });
  }

  return <Card><PlayColumn>
    <Text variant="heading">Blocked players</Text>
    <PlayStatus>{write.busy ? "Unblocking" : notice ?? (page.loading ? "Loading blocked players…"
      : page.data?.items.length === 0 ? "No blocked players." : undefined)}</PlayStatus>
    {error && <PlayError focus>{error}</PlayError>}
    {!!page.error && <PlayError onRetry={page.retry}>We couldn't load blocked players.</PlayError>}
    {page.data?.items.map((item) => <PlayColumn key={item.id}>
      <Text variant="subheading">{item.displayLabel ?? "Blocked player"}</Text>
      <Text>Blocked on: {displayTime(item.createdAt)}</Text>
      <Button variant="secondary" accessibilityLabel={`Unblock ${item.displayLabel ?? "blocked player"}`}
        loading={write.busy && removing === item.id} disabled={write.busy} onPress={() => unblock(item.id)}>Unblock</Button>
    </PlayColumn>)}
    <MoreResults page={page} />
  </PlayColumn></Card>;
}
