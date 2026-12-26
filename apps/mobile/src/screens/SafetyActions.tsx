import { useEffect, useId, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import { Button, Modal, Text, useTheme } from "@courtside/ui/native";
import { fonts, minTouchTarget, radii, spacing, typeScale } from "@courtside/ui/tokens";
import { createSafetyBlock, createSafetyReport, type SafetyReportReason, type SafetyTarget } from "../api/safety";
import { code, usePlayWrite } from "./play-data";
import { focusPlayTarget, PlayChoice, PlayColumn, PlayError, PlayStatus } from "./PlayControls";

const reasons: Record<SafetyReportReason, string> = {
  harassment: "Harassment", unsafe_conduct: "Unsafe conduct", inappropriate_content: "Inappropriate content", other: "Other",
};

export function SafetyActions({ token, target, onBlocked, onUnavailable }: {
  token: string; target?: SafetyTarget; onBlocked: () => void; onUnavailable: () => void;
}) {
  const theme = useTheme();
  const reasonLabelId = useId();
  const reasonErrorId = useId();
  const blockRef = useRef<View>(null);
  const reportRef = useRef<View>(null);
  const returnFocus = useRef<View>(null);
  const [dialog, setDialog] = useState<"block" | "report">();
  const [reason, setReason] = useState<SafetyReportReason>();
  const [details, setDetails] = useState("");
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [reasonError, setReasonError] = useState<string>();
  const [blockedTarget, setBlockedTarget] = useState<SafetyTarget>();
  const write = usePlayWrite();
  const reportTarget = target ?? blockedTarget;
  const dialogTitle = dialog === "block" ? "Block player" : "Report";
  useEffect(() => {
    if (Platform.OS !== "web" || dialog || !returnFocus.current) return;
    const frame = requestAnimationFrame(() => focusPlayTarget(returnFocus.current));
    return () => cancelAnimationFrame(frame);
  }, [dialog]);
  const openerStyle = {
    minHeight: minTouchTarget, minWidth: minTouchTarget, padding: spacing.sm, justifyContent: "center",
    alignItems: "center", borderWidth: 1, borderRadius: radii.control, borderColor: theme.border,
  } as const;

  function submit() {
    const block = dialog === "block";
    if (!reportTarget || (block && !target)) return;
    if (!block && !reason) {
      setReasonError("Choose a reason.");
      return;
    }
    setError(undefined);
    const body = reason ? { target: reportTarget, reason, ...(details.trim() ? { details: details.trim() } : {}) } : undefined;
    void write.run(JSON.stringify({ target: reportTarget, block, body }), async (key) => {
      if (block) {
        await createSafetyBlock(token, reportTarget, key);
        returnFocus.current = reportRef.current;
        setBlockedTarget(reportTarget);
        setNotice("Player blocked.");
        onBlocked();
      } else if (body) {
        await createSafetyReport(token, body, key);
        setNotice("Report sent.");
        setDetails("");
        setReason(undefined);
      }
      setDialog(undefined);
    }, (cause) => {
      if (code(cause) === "SAFETY_TARGET_NOT_FOUND") {
        setDialog(undefined);
        setBlockedTarget(undefined);
        setError("This item is unavailable.");
        onUnavailable();
      } else setProblem(block ? "We couldn't block this player. Try again." : "We couldn't send your report. Try again.");
    });
  }

  if (!reportTarget && !notice && !error) return null;
  return <PlayColumn>
    {target && !blockedTarget && <Pressable ref={blockRef} onPress={() => {
      returnFocus.current = blockRef.current; setProblem(undefined); setDialog("block");
    }}
      style={openerStyle} accessibilityRole="button"><Text variant="label">Block player</Text></Pressable>}
    {reportTarget && <Pressable ref={reportRef} onPress={() => {
      returnFocus.current = reportRef.current; setProblem(undefined); setReasonError(undefined); setDialog("report");
    }}
      style={openerStyle} accessibilityRole="button"><Text variant="label">Report</Text></Pressable>}
    <PlayStatus>{notice}</PlayStatus>
    {error && <PlayError focus>{error}</PlayError>}
    {(Platform.OS !== "web" || dialog) && <Modal open={!!dialog} title={dialogTitle} returnFocusRef={returnFocus}
      onClose={() => { if (!write.busy) setDialog(undefined); }}>
      <View ref={(node) => {
        if (Platform.OS === "web" && dialog && node) {
          (node as unknown as HTMLElement).closest('[aria-modal="true"]')?.setAttribute("aria-label", dialogTitle);
        }
      }}>
      <ScrollView style={{ maxHeight: 400 }} keyboardShouldPersistTaps="handled">
        <PlayColumn>
          {dialog === "block" ? <Text>Block this player? Their visible activity and matches will no longer appear. This does not forfeit a match.</Text>
            : <>
              <View nativeID={reasonLabelId}><Text variant="label">Reason</Text></View>
              <View accessibilityRole="radiogroup" accessibilityLabel="Reason" aria-labelledby={reasonLabelId}
                aria-invalid={reasonError ? true : undefined} aria-describedby={reasonError ? reasonErrorId : undefined}
                style={{ gap: spacing.sm }}>
                {(Object.keys(reasons) as SafetyReportReason[]).map((value) => <PlayChoice key={value} label={reasons[value]}
                  checked={reason === value} disabled={write.busy} error={reasonError} errorId={reasonErrorId}
                  onPress={() => { setReason(value); setReasonError(undefined); setProblem(undefined); }} />)}
              </View>
              {reasonError && <View nativeID={reasonErrorId}><PlayError focus>{reasonError}</PlayError></View>}
              <Text variant="label">Details (optional)</Text>
              <TextInput accessibilityLabel="Details (optional)" value={details} onChangeText={setDetails} editable={!write.busy}
                maxLength={2000} multiline style={{
                  ...typeScale.body, fontFamily: fonts.sans[0], color: theme.text, backgroundColor: theme.background,
                  textAlignVertical: "top", minHeight: minTouchTarget, minWidth: minTouchTarget,
                  borderRadius: radii.control, borderWidth: 1, borderColor: theme.border, padding: spacing.sm,
                }} />
            </>}
          {problem && <PlayError focus>{problem}</PlayError>}
          <PlayStatus>{write.busy ? (dialog === "block" ? "Blocking" : "Sending report") : undefined}</PlayStatus>
          <Button disabled={write.busy} onPress={submit}>{dialog === "block" ? write.busy ? "Blocking" : "Confirm block"
            : write.busy ? "Sending report" : "Send report"}</Button>
        </PlayColumn>
      </ScrollView>
      </View>
    </Modal>}
  </PlayColumn>;
}
