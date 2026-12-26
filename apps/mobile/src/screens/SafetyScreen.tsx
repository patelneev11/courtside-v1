import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { ScrollView, View, useWindowDimensions, type TextInput } from "react-native";
import { Alert, Button, Card, Modal, Text } from "@courtside/ui/native";
import { minTouchTarget, spacing } from "@courtside/ui/tokens";
import {
  createSafetyReport, deleteSafetyBlock, listSafetyBlocks,
  type CreateSafetyReportInput, type SafetyBlockSummary, type SafetyReportReason,
} from "../api/safety";
import { RouteHeading } from "./RouteHeading";
import { PageActions, SocialColumns, SocialError, SocialLiveStatus, SocialLoading, SocialPageItemTitle, SocialPressable, SocialTextArea, WriteIssue, focusSocialControl, socialDate } from "./SocialControls";
import { errorCode, useSocialPage, useSocialWrite, type Announce, type SessionExpired, type SocialIssue } from "./social-request";

export function SafetyScreen({ token, announce, onSessionExpired, onBack, onChanged }: {
  token: string; announce: Announce; onSessionExpired: SessionExpired; onBack: () => void; onChanged: () => void;
}) {
  const [outcome, setOutcome] = useState("");
  const [stale, setStale] = useState<SocialIssue>();
  const load = useCallback((cursor?: string) => listSafetyBlocks(token, { cursor }), [token]);
  const blocks = useSocialPage(load, onSessionExpired,
    (count) => announce(`${count} more ${count === 1 ? "block" : "blocks"} loaded.`));

  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Blocked players</RouteHeading>
      <Button variant="ghost" onPress={onBack}>Back to Feed</Button>
      {!!outcome && <Text>{outcome}</Text>}
      {stale && <SocialError issue={stale} />}
      <SocialColumns aside={<Text>Unblocking removes only your block. It may not make someone’s content visible again.</Text>}>
        <View style={{ gap: spacing.lg }}>
          <SocialLoading active={!blocks.page && blocks.busy} message="Loading blocked players…" />
          {blocks.page?.items.length === 0 && <Text>No blocked players.</Text>}
          {blocks.page?.items.map((block) => (
            <BlockRow key={block.id} token={token} block={block} focusTitle={blocks.finalPageFocusId === block.id} onSessionExpired={onSessionExpired}
              onRemoved={() => {
                blocks.update((items) => items.filter(({ id }) => id !== block.id));
                setStale(undefined);
                setOutcome("Block removed.");
                announce("Block removed.");
                onChanged();
              }} onNotFound={() => {
                setOutcome("");
                setStale({ message: "This block is unavailable." });
                blocks.reload();
                onChanged();
              }} />
          ))}
          <PageActions {...blocks} hasPage={!!blocks.page} hasMore={!!blocks.page?.nextCursor} loading="Loading blocked players…" />
        </View>
      </SocialColumns>
    </View>
  );
}

function BlockRow({ token, block, focusTitle, onSessionExpired, onRemoved, onNotFound }: {
  token: string; block: SafetyBlockSummary; focusTitle: boolean; onSessionExpired: SessionExpired; onRemoved: () => void; onNotFound: () => void;
}) {
  const write = useSocialWrite(onSessionExpired);
  const blocked = write.blocked(block.id);
  const label = block.displayLabel ?? "Blocked player";

  return (
    <Card>
      <View style={{ gap: spacing.sm }}>
        <SocialPageItemTitle focus={focusTitle}>{label}</SocialPageItemTitle>
        <Text variant="caption">{socialDate(block.createdAt)}</Text>
        <WriteIssue issue={write.issue} blocked={blocked} onStartOver={write.startOver} />
        <Button variant="secondary" loading={write.busy} disabled={write.limited || blocked}
          accessibilityLabel={`${write.busy ? "Unblocking" : "Unblock"} ${label}`}
          onPress={() => {
            void write.submit(block.id, async (key) => {
              await deleteSafetyBlock(token, block.id, key);
              onRemoved();
            }, (cause) => {
              if (errorCode(cause) !== "BLOCK_NOT_FOUND") return false;
              onNotFound();
              return true;
            });
          }}>{write.busy ? "Unblocking" : "Unblock"}</Button>
      </View>
    </Card>
  );
}

function ModalContent({ children }: { children: ReactNode }) {
  const { height } = useWindowDimensions();
  return (
    <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
      style={{ maxHeight: Math.max(minTouchTarget * 2, height - spacing.xxl * 6) }}
      contentContainerStyle={{ gap: spacing.lg }}>
      {children}
    </ScrollView>
  );
}

export function ConfirmSocialModal({ open, title, description, confirmLabel, busyLabel, returnFocusRef, onClose,
  onSessionExpired, fingerprint, action, onFailure }: {
  open: boolean; title: string; description: string; confirmLabel: string; busyLabel: string; returnFocusRef: RefObject<View | null>;
  onClose: () => void; onSessionExpired: SessionExpired; fingerprint: string; action: (key: string) => Promise<void>;
  onFailure?: (error: unknown) => boolean;
}) {
  const write = useSocialWrite(onSessionExpired);
  const blocked = write.blocked(fingerprint);
  return (
    <Modal open={open} title={title} returnFocusRef={returnFocusRef} onClose={() => { if (!write.busy) onClose(); }}>
      <ModalContent>
        <Text>{description}</Text>
        <WriteIssue issue={write.issue} blocked={blocked} onStartOver={write.startOver} />
        <Button variant="ghost" disabled={write.busy} onPress={onClose}>Cancel</Button>
        <Button loading={write.busy} disabled={write.limited || blocked}
          onPress={() => { void write.submit(fingerprint, action, onFailure); }}>
          {write.busy ? busyLabel : confirmLabel}
        </Button>
      </ModalContent>
    </Modal>
  );
}

const reasons: [SafetyReportReason, string][] = [
  ["harassment", "Harassment"],
  ["unsafe_conduct", "Unsafe conduct"],
  ["inappropriate_content", "Inappropriate content"],
  ["other", "Other"],
];
const reasonRequired = "Choose a report reason.";

export function ReportModal({ token, target, open, returnFocusRef, onClose, onSessionExpired }: {
  token: string; target: CreateSafetyReportInput["target"]; open: boolean; returnFocusRef: RefObject<View | null>;
  onClose: () => void; onSessionExpired: SessionExpired;
}) {
  const [reason, setReason] = useState<SafetyReportReason>();
  const [details, setDetails] = useState("");
  const [reasonError, setReasonError] = useState(false);
  const reasonErrorId = useId();
  const [detailsError, setDetailsError] = useState<string>();
  const [receipt, setReceipt] = useState<string>();
  const reasonInput = useRef<View>(null);
  const detailsInput = useRef<TextInput>(null);
  const write = useSocialWrite(onSessionExpired);
  const fingerprint = JSON.stringify({ target, reason, details: details.trim() });
  const blocked = write.blocked(fingerprint);

  useEffect(() => {
    if (reasonError) focusSocialControl(reasonInput.current);
  }, [reasonError]);

  function close() {
    if (write.busy) return;
    if (receipt) {
      setReceipt(undefined);
      setReason(undefined);
      setDetails("");
    }
    onClose();
  }

  function submit() {
    if (!reason) {
      if (reasonError) focusSocialControl(reasonInput.current);
      setReasonError(true);
      return;
    }
    if (Array.from(details.trim()).length > 2000) {
      setDetailsError("Enter no more than 2,000 characters.");
      detailsInput.current?.focus();
      return;
    }
    const info = details.trim();
    void write.submit(fingerprint, async (key) => {
      const result = await createSafetyReport(token, { target, reason, ...(info ? { details: info } : {}) }, key);
      setReceipt(result.id);
    });
  }

  return (
    <Modal open={open} title="Report" returnFocusRef={returnFocusRef} onClose={close}>
      <ModalContent>
        <SocialLiveStatus status={receipt ? { message: "Report sent.", revision: 1 } : undefined} />
        {receipt ? (
          <>
            <Text>Report sent.</Text>
            <Text>Receipt ID: {receipt}</Text>
            <Button onPress={close}>Done</Button>
          </>
        ) : (
          <>
            <Text>Your report goes to moderation. The other player won't be notified.</Text>
            <View accessibilityRole="radiogroup" accessibilityLabel="Report reason" style={{ gap: spacing.sm }}>
              <Text variant="label">Report reason</Text>
              {reasonError && <View nativeID={reasonErrorId}><Alert variant="error">{reasonRequired}</Alert></View>}
              {reasons.map(([value, label], index) => (
                <SocialPressable key={value} checked={reason === value} disabled={write.busy} controlRef={index === 0 ? reasonInput : undefined}
                  hint={index === 0 && reasonError ? reasonRequired : undefined}
                  describedBy={index === 0 && reasonError ? reasonErrorId : undefined}
                  onPress={() => { setReason(value); setReasonError(false); write.clear(); }}>{label}</SocialPressable>
              ))}
            </View>
            <SocialTextArea label="Details (optional)" maxLength={2000} disabled={write.busy} value={details}
              inputRef={detailsInput} error={detailsError} onChangeText={(value) => { setDetails(value); setDetailsError(undefined); write.clear(); }} />
            <WriteIssue issue={write.issue} blocked={blocked} onStartOver={write.startOver} />
            <Button variant="ghost" disabled={write.busy} onPress={close}>Cancel</Button>
            <Button loading={write.busy} disabled={write.limited || blocked} onPress={submit}>
              {write.busy ? "Sending report" : "Send report"}
            </Button>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}
