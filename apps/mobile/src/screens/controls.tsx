import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { AppState, Platform, Pressable, Text as NativeText, View } from "react-native";
import { Alert, Button, Modal, Text, useTheme, type NativeModalProps } from "@courtside/ui/native";
import { fonts, minTouchTarget, radii, spacing, typeScale } from "@courtside/ui/tokens";
import { ApiError } from "../api/client";
import { useStatusAnnouncement } from "./status-announcement";

export const errorCode = (cause: unknown) => cause instanceof ApiError ? cause.code : undefined;

export const clipRestriction = (code?: string) => code === "AGE_INELIGIBLE" ? "Clip analysis requires age screening."
  : code === "MINOR_AI_COACH_RESTRICTED" ? "Clip analysis is available only to adults." : undefined;

export const supportText = (cause: unknown) =>
  cause instanceof ApiError && cause.requestId ? ` Support code: ${cause.requestId}.` : "";

export const retryTime = (cause: unknown) =>
  cause instanceof ApiError && cause.retryAfterSeconds ? Date.now() + cause.retryAfterSeconds * 1000 : undefined;

export function useCooldown(until?: number) {
  const [, setTick] = useState(0);
  const waiting = !!until && until > Date.now();
  useEffect(() => {
    if (!until || until <= Date.now()) return;
    const timer = setTimeout(() => setTick((value) => value + 1), Math.min(until - Date.now(), 2_147_483_647));
    return () => clearTimeout(timer);
  });
  return waiting;
}

export const clockTime = (time: number) =>
  new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(time);

/** True while the app and, on web, the browser are in the foreground and online. */
export function useForeground() {
  const read = () => AppState.currentState !== "background" && AppState.currentState !== "inactive" &&
    (Platform.OS !== "web" || typeof navigator === "undefined" || navigator.onLine !== false);
  const [foreground, setForeground] = useState(read);
  useEffect(() => {
    const update = () => setForeground(read());
    const subscription = AppState.addEventListener("change", update);
    const web = Platform.OS === "web" && typeof window !== "undefined";
    if (web) {
      window.addEventListener("online", update);
      window.addEventListener("offline", update);
    }
    return () => {
      subscription.remove();
      if (web) {
        window.removeEventListener("online", update);
        window.removeEventListener("offline", update);
      }
    };
  }, []);
  return foreground;
}

/** A live region that stays mounted so that changes to its text are announced. */
export function Status({ message }: { message?: string }) {
  useStatusAnnouncement(message);
  return (
    <View accessibilityLiveRegion="polite" aria-live="polite">
      {message ? <Text>{message}</Text> : null}
    </View>
  );
}

export function Failure({ message, children }: { message?: string; children?: ReactNode }) {
  if (!message) return null;
  return <View style={{ gap: spacing.sm }}><Alert variant="error">{message}</Alert>{children}</View>;
}

export function Checkbox({ label, checked, onChange, disabled }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable accessibilityRole="checkbox" accessibilityLabel={label} aria-checked={checked}
      accessibilityState={{ checked, disabled }} disabled={disabled} onPress={() => onChange(!checked)}
      {...(Platform.OS === "web" ? { onKeyDown: (event: { key: string; preventDefault: () => void }) => {
        if (event.key !== " ") return;
        event.preventDefault();
        onChange(!checked);
      } } : {})}
      style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: minTouchTarget, minWidth: minTouchTarget }}>
      <View style={{
        width: 24, height: 24, borderWidth: 2, borderRadius: spacing.xs, alignItems: "center", justifyContent: "center",
        borderColor: checked ? theme.primary : theme.border,
      }}>
        {checked && <View style={{ width: 7, height: 13, borderRightWidth: 2, borderBottomWidth: 2, borderColor: theme.text, transform: [{ rotate: "45deg" }] }} />}
      </View>
      <View style={{ flex: 1 }}><Text>{label}</Text></View>
    </Pressable>
  );
}

export function Progress({ label, fraction }: { label: string; fraction: number }) {
  const theme = useTheme();
  const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <View style={{ gap: spacing.xs }}>
      <Text variant="label">{label}: {percent}%</Text>
      <View accessible accessibilityRole="progressbar" accessibilityLabel={`${label}: ${percent}%`}
        accessibilityValue={{ min: 0, max: 100, now: percent }} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
        style={{ height: spacing.md, borderWidth: 1, borderColor: theme.border, borderRadius: radii.pill, overflow: "hidden" }}>
        <View style={{ width: `${percent}%`, height: "100%", backgroundColor: theme.primary }} />
      </View>
    </View>
  );
}

export function ConfirmTrigger({ children, accessibilityLabel, disabled, onPress }: {
  children: string; accessibilityLabel?: string; disabled?: boolean; onPress: (opener: RefObject<View | null>) => void;
}) {
  const opener = useRef<View>(null);
  const theme = useTheme();
  return (
    <Pressable ref={opener} accessibilityRole="button" accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }} disabled={disabled} onPress={() => onPress(opener)}
      style={({ pressed }) => ({
        alignItems: "center", justifyContent: "center", minHeight: minTouchTarget, minWidth: minTouchTarget,
        backgroundColor: theme.accent, borderWidth: 1, borderColor: pressed ? theme.text : theme.border,
        borderRadius: radii.control, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, opacity: disabled ? 0.65 : 1,
      })}>
      <NativeText style={{ ...typeScale.label, fontFamily: fonts.sans[0], color: theme.onAccent }}>{children}</NativeText>
    </Pressable>
  );
}

export function Confirm({ open, title, body, confirm, busyLabel, busy, error, onConfirm, onClose, returnFocusRef }: {
  open: boolean; title: string; body: string; confirm: string; busyLabel: string; busy: boolean;
  error?: string; onConfirm: () => void; onClose: () => void; returnFocusRef?: NativeModalProps["returnFocusRef"];
}) {
  return (
    <Modal open={open} title={title} closeLabel="Close confirmation" returnFocusRef={returnFocusRef} onClose={() => { if (!busy) onClose(); }}>
      <Text>{body}</Text>
      <Status message={busy ? busyLabel : undefined} />
      <Failure message={error} />
      <Button loading={busy} onPress={onConfirm}>{busy ? busyLabel : confirm}</Button>
      <Button variant="ghost" disabled={busy} onPress={onClose}>Cancel</Button>
    </Modal>
  );
}
