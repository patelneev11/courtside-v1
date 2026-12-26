import { useEffect, useId, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { AccessibilityInfo, findNodeHandle, Platform, Pressable, Text as NativeText, TextInput, useWindowDimensions, View } from "react-native";
import { Alert, Button, Icon, Text, useTheme } from "@courtside/ui/native";
import { fonts, minTouchTarget, radii, spacing, typeScale } from "@courtside/ui/tokens";
import type { SocialIssue } from "./social-request";
import { useStatusAnnouncement } from "./status-announcement";

export type SocialStatus = { message: string; revision: number };

export function SocialLiveStatus({ status }: { status?: SocialStatus }) {
  useStatusAnnouncement(status?.message, status?.revision);
  return Platform.OS === "web" ? (
    <View accessibilityLiveRegion="polite" aria-atomic style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
      {status && <Text key={status.revision}>{status.message}</Text>}
    </View>
  ) : null;
}

export function SocialLoading({ active, message }: { active: boolean; message: string }) {
  const [status, setStatus] = useState<SocialStatus>();
  useEffect(() => {
    setStatus(active ? { message, revision: 1 } : undefined);
  }, [active, message]);
  return <><SocialLiveStatus status={status} />{active && <Text>{message}</Text>}</>;
}

export function SocialError({ issue }: { issue: SocialIssue }) {
  const ref = useRef<View>(null);
  useEffect(() => {
    if (Platform.OS === "web") {
      ref.current?.focus();
    } else {
      const handle = findNodeHandle(ref.current);
      if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
    }
  }, [issue]);
  return <View ref={ref} {...(Platform.OS === "web" ? { tabIndex: -1 } : { accessible: true })}>
    <Alert variant="error">{issue.message}</Alert>
  </View>;
}

export function focusSocialControl(control: NativeText | View | null) {
  if (Platform.OS === "web") {
    control?.focus();
  } else {
    const handle = findNodeHandle(control);
    if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
  }
}

export function SocialPageItemTitle({ children, focus }: { children: string; focus?: boolean }) {
  const title = useRef<NativeText>(null);
  const theme = useTheme();
  useEffect(() => {
    if (focus) focusSocialControl(title.current);
  }, [focus]);
  return <NativeText ref={title} accessibilityRole="header"
    {...(Platform.OS === "web" ? { tabIndex: -1 } : { accessible: true })}
    style={{ ...typeScale.subheading, fontFamily: fonts.sans[0], color: theme.text }}>{children}</NativeText>;
}

export function PageActions({ issue, busy, limited, hasPage, hasMore, reload, more, loading }: {
  issue?: SocialIssue; busy: boolean; limited: boolean; hasPage: boolean; hasMore: boolean;
  reload: () => void; more: () => void; loading: string;
}) {
  return (
    <>
      {issue && <SocialError issue={issue} />}
      {!hasPage && issue && <Button variant="secondary" disabled={limited} onPress={reload}>Try again</Button>}
      {hasMore && (
        <Button variant="secondary" disabled={limited} loading={busy} onPress={more}>
          {busy ? loading : issue ? "Try again" : "Load more"}
        </Button>
      )}
    </>
  );
}

export function WriteIssue({ issue, blocked, onStartOver }: { issue?: SocialIssue; blocked: boolean; onStartOver: () => void }) {
  return (
    <>
      {issue && <SocialError issue={issue} />}
      {blocked && <Button variant="secondary" onPress={onStartOver}>Start a new attempt</Button>}
    </>
  );
}

export function SocialPressable({ children, label, onPress, checked, selected, disabled, controlRef, hint, describedBy }: {
  children: string; label?: string; onPress: () => void; checked?: boolean; selected?: boolean;
  disabled?: boolean; controlRef?: RefObject<View | null> | ((view: View | null) => void); hint?: string; describedBy?: string;
}) {
  const theme = useTheme();
  const active = checked ?? selected ?? false;
  const pressedState = selected === undefined ? {} : { "aria-pressed": selected };
  return (
    <Pressable ref={(view) => {
      if (typeof controlRef === "function") controlRef(view);
      else if (controlRef) controlRef.current = view;
    }} accessibilityLabel={label} accessibilityRole={checked === undefined ? "button" : "radio"}
      accessibilityHint={hint} aria-describedby={describedBy}
      accessibilityState={{ checked, selected, disabled }} aria-checked={checked} {...pressedState}
      disabled={disabled} onPress={onPress}
      style={({ pressed, focused }: { pressed: boolean; focused?: boolean }) => ({
        minHeight: minTouchTarget, minWidth: minTouchTarget, justifyContent: "center", alignItems: "center",
        flexDirection: "row", flexWrap: "wrap", gap: spacing.sm,
        paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: radii.control, borderWidth: active ? 2 : 1,
        borderColor: focused || pressed ? theme.text : active ? theme.primary : theme.border, opacity: disabled ? 0.65 : 1,
      })}>
      <Text variant="label">{children}</Text>
      {checked && <Icon name="check" size="sm" color={theme.text} />}
    </Pressable>
  );
}

export function SocialTextArea({ inputRef, label, value, onChangeText, maxLength, error, disabled, required }: {
  inputRef?: Ref<TextInput>; label: string; value: string; onChangeText: (value: string) => void; maxLength: number;
  error?: string; disabled?: boolean; required?: boolean;
}) {
  const theme = useTheme();
  const descriptionId = useId();
  const limit = `${maxLength.toLocaleString()} characters maximum.`;
  return (
    <View style={{ gap: spacing.xs }}>
      <Text variant="label">{label}{required ? " *" : ""}</Text>
      <TextInput ref={inputRef} accessibilityLabel={required ? `${label}, required` : label}
        accessibilityHint={[limit, error].filter(Boolean).join(" ")} aria-describedby={descriptionId} aria-invalid={!!error}
        accessibilityState={{ disabled }} editable={!disabled} value={value} onChangeText={onChangeText}
        multiline numberOfLines={3} style={{
          ...typeScale.body, fontFamily: fonts.sans[0], color: theme.text, backgroundColor: theme.background,
          minHeight: minTouchTarget * 2, minWidth: minTouchTarget, borderWidth: 1, borderColor: error ? theme.error : theme.border,
          borderRadius: radii.control, padding: spacing.md, textAlignVertical: "top",
        }} />
      <View nativeID={descriptionId}>
        <Text variant="caption">{`${Array.from(value.trim()).length.toLocaleString()} / ${maxLength.toLocaleString()} characters`}</Text>
        <View accessibilityLiveRegion="assertive">
          {error && <NativeText style={{ ...typeScale.caption, fontFamily: fonts.sans[0], color: theme.error }}>{error}</NativeText>}
        </View>
      </View>
    </View>
  );
}

export function SocialForm({ children }: { children: ReactNode }) {
  return <View style={{ gap: spacing.lg, width: "100%", maxWidth: 480, alignSelf: "center" }}>{children}</View>;
}

export function SocialColumns({ children, aside }: { children: ReactNode; aside: ReactNode }) {
  const { width } = useWindowDimensions();
  const wide = width >= 1024;
  return (
    <View style={{ flexDirection: wide ? "row" : "column", alignItems: wide ? "flex-start" : "stretch", gap: spacing.xxl }}>
      <View style={{ width: wide ? 360 : undefined }}>{aside}</View>
      <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: spacing.lg }}>{children}</View>
    </View>
  );
}

export function socialDate(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
