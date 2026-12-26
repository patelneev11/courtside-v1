import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { CSSProperties, ReactNode } from "react";
import { AccessibilityInfo, Platform, Text as NativeText } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Alert, Badge, Button, Input, Text, ThemeProvider } from "../native/index.js";
import { getTheme } from "../tokens/index.js";

type MockContainer = { accessibilityLabel?: string; children?: ReactNode; style?: CSSProperties };

vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Platform: { OS: "ios" },
  ActivityIndicator: () => null,
  Pressable: ({ accessibilityLabel, children }: MockContainer) => (
    <button aria-label={accessibilityLabel}>{children}</button>
  ),
  Text: ({ accessibilityLabel, accessibilityLiveRegion, children, style }: MockContainer & {
    accessibilityLiveRegion?: "assertive" | "polite";
  }) => (
    <span aria-label={accessibilityLabel} aria-live={accessibilityLiveRegion} style={style}>{children}</span>
  ),
  TextInput: ({ accessibilityLabel, accessibilityHint, style }: MockContainer & {
    accessibilityLabel: string;
    accessibilityHint?: string;
  }) => <input aria-label={accessibilityLabel} data-hint={accessibilityHint} style={style} />,
  View: ({ accessibilityLabel, accessibilityLiveRegion, children }: MockContainer & {
    accessibilityLiveRegion?: "assertive" | "polite";
  }) => (
    <div aria-label={accessibilityLabel} aria-live={accessibilityLiveRegion}>{children}</div>
  ),
}));

beforeEach(() => {
  Platform.OS = "ios";
  AccessibilityInfo.announceForAccessibilityWithOptions = undefined;
  vi.clearAllMocks();
});
afterEach(cleanup);

describe.each(["light", "dark"] as const)("%s native components", (mode) => {
  it("preserves semantic foregrounds for nested text", () => {
    const { onPrimary, onAccent } = getTheme(mode);
    render(
      <ThemeProvider mode={mode}>
        <Button><Text>Primary action</Text></Button>
        <Button variant="secondary"><Text>Secondary action</Text></Button>
        <Badge variant="primary"><Text>Primary badge</Text></Badge>
        <Badge variant="accent"><Text>Accent badge</Text></Badge>
        <Alert variant="success"><Text>Profile saved.</Text></Alert>
      </ThemeProvider>,
    );

    for (const label of ["Primary action", "Primary badge"]) {
      expect(screen.getByText(label)).toHaveStyle({ color: onPrimary });
    }
    for (const label of ["Secondary action", "Accent badge", "Profile saved."]) {
      expect(screen.getByText(label)).toHaveStyle({ color: onAccent });
    }
  });
});

it("forwards the accessible button name and both input dimensions", () => {
  render(
    <>
      <Button accessibilityLabel="Dismiss">×</Button>
      <Input label="Email" />
    </>,
  );

  expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Email" })).toHaveStyle({ minWidth: "44px", minHeight: "44px" });
});

it("announces new validation errors on iOS without repeating unchanged errors", () => {
  const announce = vi.mocked(AccessibilityInfo.announceForAccessibility);
  const { rerender } = render(<Input label="Email" />);
  expect(announce).not.toHaveBeenCalled();

  rerender(<Input label="Email" error="Email is required." />);
  rerender(<Input label="Email" error="Email is required." helperText="Use your work email." />);
  rerender(<Input label="Email" error="Email is invalid." />);
  rerender(<Input label="Email" error="" />);
  rerender(<Input label="Email" error="Email is invalid." />);
  expect(announce.mock.calls).toEqual([
    ["Email is required."],
    ["Email is invalid."],
    ["Email is invalid."],
  ]);
});

it("announces the initial alert and changed text on iOS", () => {
  const announce = vi.mocked(AccessibilityInfo.announceForAccessibility);
  const { rerender } = render(<Alert variant="error">Could not save.</Alert>);
  expect(announce).toHaveBeenCalledExactlyOnceWith("Could not save.");

  rerender(<Alert variant="warning">Could not save.</Alert>);
  rerender(<Alert variant="success"><Text>Profile saved.</Text><Text>Continue to your account.</Text></Alert>);
  expect(announce.mock.calls).toEqual([
    ["Could not save."],
    ["Profile saved. Continue to your account."],
  ]);
});

function LocalizedMessage({ text, accessibilityLabel }: { text: string; accessibilityLabel?: string }) {
  return <NativeText accessibilityLabel={accessibilityLabel}>{text}</NativeText>;
}

it("announces initial and updated explicit labels for a custom alert child", () => {
  const announce = vi.mocked(AccessibilityInfo.announceForAccessibility);
  const { rerender } = render(
    <Alert accessibilityLabel="Could not save.">
      <LocalizedMessage text="Save failed" />
    </Alert>,
  );

  expect(screen.getByLabelText("Could not save.")).toHaveTextContent("Save failed");
  expect(announce).toHaveBeenCalledExactlyOnceWith("Could not save.");
  rerender(<Alert accessibilityLabel="Could not save."><LocalizedMessage text="Save still failing" /></Alert>);
  rerender(<Alert accessibilityLabel="Saved."><LocalizedMessage text="Success" /></Alert>);
  expect(announce.mock.calls).toEqual([["Could not save."], ["Saved."]]);
});

it("uses labels on nested children without guessing what a custom child renders", () => {
  const announce = vi.mocked(AccessibilityInfo.announceForAccessibility);
  const { rerender } = render(<Alert><LocalizedMessage text="Save failed" /></Alert>);
  expect(screen.getByText("Save failed")).toBeInTheDocument();
  expect(announce).not.toHaveBeenCalled();

  rerender(
    <Alert>
      <Text>
        <LocalizedMessage text="Save failed" accessibilityLabel="Could not save." />
        <Text>Try again.</Text>
      </Text>
    </Alert>,
  );
  expect(announce).toHaveBeenCalledExactlyOnceWith("Could not save. Try again.");
});

it("queues simultaneous validation errors when the iOS API supports it", () => {
  const announceWithOptions = vi.fn();
  AccessibilityInfo.announceForAccessibilityWithOptions = announceWithOptions;
  const fields = (emailError?: string, passwordError?: string) => (
    <>
      <Input label="Email" error={emailError} />
      <Input label="Password" error={passwordError} />
    </>
  );
  const { rerender } = render(fields());

  rerender(fields("Email is required.", "Password is required."));

  expect(announceWithOptions.mock.calls).toEqual([
    ["Email is required.", { queue: true }],
    ["Password is required.", { queue: true }],
  ]);
  expect(AccessibilityInfo.announceForAccessibility).not.toHaveBeenCalled();
});

it("keeps Android live-region behavior without also announcing through the iOS path", () => {
  Platform.OS = "android";
  render(
    <>
      <Input label="Email" error="Email is required." />
      <Alert variant="error">Could not save.</Alert>
    </>,
  );

  expect(AccessibilityInfo.announceForAccessibility).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: "Email" })).toHaveAttribute("data-hint", "Email is required.");
  expect(screen.getByText("Email is required.")).toHaveAttribute("aria-live", "assertive");
  expect(screen.getByText("Could not save.").parentElement).toHaveAttribute("aria-live", "assertive");
});
