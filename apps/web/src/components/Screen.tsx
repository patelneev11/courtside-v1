"use client";

import { Alert, ScreenContainer, Text } from "@courtside/ui/web";
import { spacing } from "@courtside/ui/tokens";
import type { CSSProperties, ReactNode } from "react";

// Foundation screen spec cap; @courtside/ui has no width token yet.
const formMaxWidth = 480;

export const visuallyHidden: CSSProperties = {
  position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap",
};

// Stays mounted so screen readers announce a message written into it.
export function ErrorAlert({ id, message }: { id?: string; message?: string }) {
  return (
    <div id={id} style={message ? undefined : visuallyHidden}>
      <Alert variant="error">{message}</Alert>
    </div>
  );
}

export function Screen({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <ScreenContainer>
      <div style={{ display: "grid", gap: spacing.lg, width: "100%", maxWidth: formMaxWidth, margin: "0 auto", paddingBlock: spacing.xxl }}>
        <Text variant="label">Courtside</Text>
        <Text variant="display">{title}</Text>
        <Text>{body}</Text>
        {children}
      </div>
    </ScreenContainer>
  );
}
