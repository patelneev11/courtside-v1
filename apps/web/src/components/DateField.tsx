"use client";

import { Text, useTheme } from "@courtside/ui/web";
import { getTheme, minTouchTarget, radii, spacing, typeScale } from "@courtside/ui/tokens";
import { useId } from "react";

type Props = { label: string; name: string; value: string; error?: string; disabled?: boolean; onChangeText: (value: string) => void };

// @courtside/ui Input has no date type.
export function DateField({ label, name, value, error, disabled, onChangeText }: Props) {
  const theme = useTheme();
  const id = useId();
  const { fontSize, fontWeight, lineHeight } = typeScale.body;
  return (
    <div style={{ display: "grid", gap: spacing.xs }}>
      <label htmlFor={id}><Text variant="label">{label}<span aria-hidden="true"> *</span></Text></label>
      <input
        id={id} name={name} type="date" required disabled={disabled} value={value}
        onChange={(event) => onChangeText(event.currentTarget.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        style={{
          fontFamily: "inherit", fontSize, fontWeight, lineHeight: `${lineHeight}px`,
          backgroundColor: theme.background, color: theme.text, colorScheme: theme === getTheme("dark") ? "dark" : "light",
          minHeight: minTouchTarget, minWidth: 0, width: "100%", boxSizing: "border-box", padding: `${spacing.sm}px ${spacing.md}px`,
          border: `1px solid ${error ? theme.error : theme.border}`, borderRadius: radii.control,
          outlineColor: theme.text, opacity: disabled ? 0.65 : 1,
        }}
      />
      {error && <span id={`${id}-error`} role="alert" style={{ color: theme.error, fontSize: typeScale.caption.fontSize }}>{error}</span>}
    </div>
  );
}
