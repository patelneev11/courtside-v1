import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AccessibilityInfo, findNodeHandle, Platform, Pressable, Text as NativeText, useWindowDimensions, View } from "react-native";
import { Alert, Button, Text, useTheme } from "@courtside/ui/native";
import { minTouchTarget, radii, spacing } from "@courtside/ui/tokens";
import { useStatusAnnouncement } from "./status-announcement";

export function PlayStatus({ children }: { children?: string }) {
  useStatusAnnouncement(children);
  return <View accessibilityLiveRegion="polite" aria-live="polite"><Text>{children}</Text></View>;
}

export function PlayError({ children, onRetry, focus }: { children: string; onRetry?: () => void; focus?: boolean }) {
  const ref = useRef<View>(null);
  useEffect(() => {
    if (!focus) return;
    focusPlayTarget(ref.current);
  }, [children, focus]);
  return <View style={{ gap: spacing.sm }} ref={ref} {...(Platform.OS === "web" ? { tabIndex: -1 } : { accessible: true })}>
    <Alert variant="error">{children}</Alert>
    {onRetry && <Button variant="secondary" onPress={onRetry}>Try again</Button>}
  </View>;
}

export function focusPlayTarget(target: View | NativeText | null) {
  if (Platform.OS === "web") target?.focus();
  else {
    const handle = findNodeHandle(target);
    if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
  }
}

export function PlayChoice({ label, checked, role = "radio", onPress, disabled, error, errorId }: {
  label: string; checked: boolean; role?: "radio" | "switch"; onPress: () => void; disabled?: boolean;
  error?: string; errorId?: string;
}) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const [border, outline] = checked ? [theme.primary, theme.primary] : [theme.border, theme.text];
  const name = label + (role === "switch" ? (checked ? " · On" : " · Off") : checked ? " · Selected" : "");
  return <Pressable accessibilityRole={role} accessibilityLabel={name} accessibilityState={{ checked, disabled }}
    accessibilityHint={error} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
    aria-checked={checked} onPress={onPress} disabled={disabled} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    {...(Platform.OS === "web" ? { onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== " " || disabled) return;
      event.preventDefault();
      onPress();
    } } : {})}
    style={{
      minHeight: minTouchTarget, minWidth: minTouchTarget, justifyContent: "center",
      padding: spacing.sm, borderWidth: focused ? 2 : 1, borderRadius: radii.control,
      borderColor: focused ? outline : border, backgroundColor: theme.surface,
    }}>
    <Text>{name}</Text>
  </Pressable>;
}

export function MoreResults({ page }: { page: { data?: { nextCursor: string | null }; loadMore: () => Promise<void>; moreLoading?: boolean; moreError?: boolean } }) {
  if (!page.data?.nextCursor) return null;
  return <>
    {page.moreError && <PlayError>We couldn't load more results.</PlayError>}
    <Button variant="secondary" loading={page.moreLoading} onPress={() => { void page.loadMore(); }}>Load more</Button>
  </>;
}

export function PlayColumn({ children }: { children: ReactNode }) {
  return <View style={{ gap: spacing.md, minWidth: 0 }}>{children}</View>;
}

export function useWidePlay() {
  return useWindowDimensions().width >= 768 && Platform.OS === "web";
}

export function RankingTable({ columns, rows, label }: {
  columns: readonly string[]; rows: { key: string; cells: ReactNode[] }[]; label: string;
}) {
  const theme = useTheme();
  if (!rows.length) return null;
  const rowStyle = { flexDirection: "row", gap: spacing.md, padding: spacing.md, borderBottomWidth: 1, borderColor: theme.border } as const;
  const cellStyle = { flex: 1, minWidth: 0 } as const;
  return <View role="table" accessibilityLabel={label}>
    <View role="row" style={rowStyle}>
      {columns.map((title) => <View key={title} role="columnheader" style={cellStyle}><Text variant="label">{title}</Text></View>)}
    </View>
    {rows.map((row) => <View key={row.key} role="row" style={rowStyle}>
      {row.cells.map((cell, index) => <View key={columns[index]} role="cell" style={cellStyle}>{cell}</View>)}
    </View>)}
  </View>;
}
