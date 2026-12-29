import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, forwardRef, useEffect, useRef } from "react";
import type { CSSProperties, ReactNode } from "react";
import { AccessibilityInfo, findNodeHandle, Platform, Text as NativeText } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Alert, Avatar, Badge, Button, EmptyState, HudCallout, Icon, Input, LeaderboardRow, Logo, Modal, Pill, Progress, RatingBadge, Sheet, Tabs, Text, ThemeProvider, iconNames } from "../native/index.js";
import { getTheme } from "../tokens/index.js";

type MockContainer = {
  accessibilityLabel?: string;
  accessible?: boolean;
  accessibilityRole?: string;
  accessibilityState?: { selected?: boolean };
  accessibilityValue?: { min?: number; max?: number; now?: number; text?: string };
  accessibilityViewIsModal?: boolean;
  children?: ReactNode;
  style?: CSSProperties;
};

vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn(), setAccessibilityFocus: vi.fn() },
  findNodeHandle: vi.fn((node: unknown) => node instanceof HTMLElement ? node.getAttribute("role") === "heading" ? 101 : 202 : null),
  Platform: { OS: "ios" },
  ActivityIndicator: () => null,
  Pressable: ({ accessibilityLabel, accessibilityRole, accessibilityState, disabled, onPress, children, style }: Omit<MockContainer, "style"> & {
    disabled?: boolean;
    onPress?: () => void;
    style?: (state: { pressed: boolean }) => CSSProperties;
  }) => (
    <button role={accessibilityRole} aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}
      data-selected={accessibilityState?.selected} aria-selected={accessibilityRole === "tab" ? accessibilityState?.selected : undefined}
      style={style?.({ pressed: false })}>{children}</button>
  ),
  Text: forwardRef<HTMLSpanElement, MockContainer & {
    accessibilityLiveRegion?: "assertive" | "polite";
  }>(function Text({ accessibilityLabel, accessibilityLiveRegion, accessibilityRole, children, style }, ref) {
    return <span ref={ref} role={accessibilityRole === "header" ? "heading" : undefined} aria-label={accessibilityLabel}
      aria-live={accessibilityLiveRegion} style={style}>{children}</span>;
  }),
  TextInput: forwardRef<HTMLInputElement, MockContainer & {
    accessibilityLabel: string;
    accessibilityHint?: string;
    autoComplete?: string;
    keyboardType?: string;
    secureTextEntry?: boolean;
  }>(function TextInput({ accessibilityLabel, accessibilityHint, autoComplete, keyboardType, secureTextEntry, style }, ref) {
    return <input ref={ref} aria-label={accessibilityLabel} data-hint={accessibilityHint} autoComplete={autoComplete}
      data-keyboard={keyboardType} type={secureTextEntry ? "password" : "text"} style={style} />;
  }),
  View: ({ accessible, accessibilityElementsHidden, accessibilityLabel, accessibilityLiveRegion, accessibilityRole, accessibilityValue, accessibilityViewIsModal,
    importantForAccessibility, testID, children, style }: MockContainer & {
    accessibilityElementsHidden?: boolean;
    accessibilityLiveRegion?: "assertive" | "polite";
    importantForAccessibility?: string;
    testID?: string;
  }) => (
    <div role={accessibilityRole === "image" ? "img" : accessibilityRole}
      aria-hidden={accessibilityElementsHidden} data-important-for-accessibility={importantForAccessibility} data-testid={testID}
      aria-valuemin={accessibilityValue?.min} aria-valuemax={accessibilityValue?.max} aria-valuenow={accessibilityValue?.now} aria-valuetext={accessibilityValue?.text}
      aria-label={accessibilityLabel} aria-live={accessibilityLiveRegion} data-modal={accessibilityViewIsModal} data-accessible={accessible} style={style}>{children}</div>
  ),
  Image: ({ accessible, accessibilityLabel, source, style }: MockContainer & { source: { uri: string } }) => (
    <img alt={accessible === false ? "" : accessibilityLabel} src={source.uri} style={style} />
  ),
  Modal: function Modal({ visible, onRequestClose, onShow, onDismiss, children }: MockContainer & {
    visible: boolean;
    onRequestClose: () => void;
    onShow: () => void;
    onDismiss: () => void;
  }) {
    const wasVisible = useRef(false);
    useEffect(() => {
      if (visible && !wasVisible.current) onShow();
      if (!visible && wasVisible.current && Platform.OS === "ios") onDismiss();
      wasVisible.current = visible;
    }, [visible, onShow, onDismiss]);
    return visible
      ? <div data-testid="native-modal" onKeyDown={(event) => { if (event.key === "Escape") onRequestClose(); }}>{children}</div>
      : null;
  },
}));

beforeEach(() => {
  Platform.OS = "ios";
  AccessibilityInfo.announceForAccessibilityWithOptions = undefined;
  vi.clearAllMocks();
});
afterEach(cleanup);

it("provides determinate and indeterminate native accessibility values", () => {
  render(<><Progress label="Upload" value={50} /><Progress label="Analyze" />
    <Progress label="Over" value={110} /><Progress label="Under" value={-10} /><Progress label="Unknown" value={Infinity} /></>);
  const upload = screen.getByRole("progressbar", { name: "Upload" });
  expect(upload).toHaveAttribute("aria-valuemin", "0");
  expect(upload).toHaveAttribute("aria-valuemax", "100");
  expect(upload).toHaveAttribute("aria-valuenow", "50");
  expect(screen.getByText("Upload · 50%")).toBeVisible();
  expect(screen.getByRole("progressbar", { name: "Analyze" })).not.toHaveAttribute("aria-valuenow");
  expect(screen.getByRole("progressbar", { name: "Unknown" })).toHaveAttribute("aria-valuetext", "In progress");
  expect(screen.getByRole("progressbar", { name: "Over" })).toHaveAttribute("aria-valuenow", "100");
  expect(screen.getByRole("progressbar", { name: "Under" })).toHaveAttribute("aria-valuenow", "0");
});

it.each(["light", "dark"] as const)("renders %s native HUD readings and missing measurements", (mode) => {
  const { hud } = getTheme(mode);
  render(<ThemeProvider mode={mode}>
    <HudCallout label="Knee angle" value={0} unit="°" status="Estimated" />
    <HudCallout label="Racquet speed" unit="m/s" /><HudCallout label="Hip rotation" status="Out of frame" />
  </ThemeProvider>);
  expect(screen.getByText("Knee angle").parentElement).toHaveStyle({ backgroundColor: hud.calloutBg });
  expect(screen.getByText("0 °")).toHaveStyle({ color: hud.calloutText, fontFamily: "JetBrains Mono" });
  expect(screen.getByText("Estimated")).toBeVisible();
  expect(screen.getByText("Not measured")).toBeVisible();
  expect(screen.getByText("Racquet speed").parentElement).not.toHaveTextContent("m/s");
  expect(screen.getByText("Out of frame")).toBeVisible();
});

it("does not display non-finite native HUD readings or their units", () => {
  render(<><HudCallout label="Angle" value={NaN} unit="°" />
    <HudCallout label="Speed" value={Infinity} unit="m/s" status="Out of frame" /></>);
  expect(screen.getByText("Not measured")).toBeVisible();
  expect(screen.getByText("Out of frame")).toBeVisible();
  expect(screen.queryByText(/NaN|Infinity|°|m\/s/)).not.toBeInTheDocument();
});

it.each(["light", "dark"] as const)("renders %s native leaderboard rows with optional interaction", (mode) => {
  const onPress = vi.fn();
  render(<ThemeProvider mode={mode}>
    <LeaderboardRow rank={3} name="Jamie" metric={1500} delta="+20" badge="Established" isCurrentUser onPress={onPress} />
    <LeaderboardRow rank={4} name="Maya" metric={1400} />
  </ThemeProvider>);
  const row = screen.getByRole("button", { name: "#3, Jamie (You), 1500, +20, Established" });
  expect(row).toHaveStyle({ minHeight: "44px", minWidth: "44px", backgroundColor: getTheme(mode).surface });
  expect(screen.getByText("1500")).toHaveStyle({ fontFamily: "JetBrains Mono" });
  expect(screen.getByLabelText("#4, Maya, 1400")).toBeVisible();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  fireEvent.click(row);
  expect(onPress).toHaveBeenCalledOnce();
});

it("exposes hero typography as a heading and kicker as regular text", () => {
  render(<><Text variant="hero">Play your match</Text><Text variant="kicker">COURT ONE</Text><Text /></>);
  expect(screen.getByRole("heading", { name: "Play your match" })).toHaveStyle({ fontSize: "56px", fontWeight: "800", letterSpacing: "-1.68px" });
  expect(screen.getByText("COURT ONE")).not.toHaveAttribute("role");
  expect(screen.getByText("COURT ONE")).toHaveStyle({ letterSpacing: "1.2px" });
});

it.each(["light", "dark"] as const)("renders %s logo variants with accessible names", (mode) => {
  const theme = getTheme(mode);
  render(<ThemeProvider mode={mode}>
    <Logo /><Logo variant="emblem" size="sm" accessibilityLabel="Club emblem" />
    <Logo variant="wordmark" accessibilityLabel="Club name" /><Logo variant="lockup" accessibilityLabel="Club lockup" />
  </ThemeProvider>);
  const full = screen.getByRole("img", { name: "Courtside" });
  expect(full).toHaveStyle({ flexDirection: "column" });
  expect(full.querySelector("img")).toHaveAttribute("src", expect.stringMatching(/^data:image\/png;base64,/));
  expect(full.querySelector("img")).toHaveAttribute("alt", "");
  const emblem = screen.getByRole("img", { name: "Club emblem" });
  expect(emblem.querySelector("img")).toHaveStyle({ width: "36px" });
  expect(emblem).not.toHaveTextContent("courtside");
  const wordmark = screen.getByRole("img", { name: "Club name" });
  expect(wordmark.querySelector("img")).toBeNull();
  expect(wordmark.firstChild).toHaveStyle({ color: mode === "light" ? theme.accent : theme.text, fontFamily: "Georgia" });
  expect(screen.getByRole("img", { name: "Club lockup" })).toHaveStyle({ flexDirection: "row" });
});

it("draws each native icon, excludes decorative icons from accessibility, and supports overrides", () => {
  const { container } = render(<>
    {iconNames.map((name) => <Icon key={name} name={name} />)}
    <Icon name="plus" size={48} color="red" strokeWidth={2} accessibilityLabel="Add booking" />
  </>);
  const decorative = container.querySelectorAll('[data-accessible="false"]');
  expect(decorative).toHaveLength(iconNames.length);
  expect(Array.from(decorative).every((icon) => icon.childElementCount > 0)).toBe(true);
  expect(screen.getAllByRole("img")).toHaveLength(1);
  const plus = screen.getByRole("img", { name: "Add booking" });
  expect(plus).toHaveAttribute("data-accessible", "true");
  expect(plus).toHaveStyle({ width: "48px", height: "48px" });
  expect(plus.firstChild).toHaveStyle({ backgroundColor: "rgb(255, 0, 0)", height: "4px" });
});

describe.each(["light", "dark"] as const)("%s Phase 2 native components", (mode) => {
  it("forwards autocomplete and the input ref, with date entry using the default native keyboard", () => {
    const ref = createRef<HTMLInputElement>();
    render(<ThemeProvider mode={mode}><Input label="Birthday" type="date" autoComplete="birthdate-full" ref={ref} /></ThemeProvider>);
    const input = screen.getByRole("textbox", { name: "Birthday" });
    expect(input).toHaveAttribute("autocomplete", "birthdate-full");
    expect(input).toHaveAttribute("data-keyboard", "default");
    expect(ref.current).toBe(input);
    ref.current?.focus();
    expect(input).toHaveFocus();
  });

  it("names touch-sized interactive pills, exposes their state and leaves static pills non-interactive", () => {
    const theme = getTheme(mode);
    const onPress = vi.fn();
    render(<ThemeProvider mode={mode}>
      <Pill selected onPress={onPress} accessibilityLabel="Singles filter"><Text>Singles</Text></Pill>
      <Pill onPress={onPress}>Doubles</Pill>
      <Pill disabled onPress={onPress}>Unavailable</Pill>
      <Pill>Indoor</Pill>
    </ThemeProvider>);
    const selected = screen.getByRole("button", { name: "Singles filter" });
    const inactive = screen.getByRole("button", { name: "Doubles" });
    const disabled = screen.getByRole("button", { name: "Unavailable" });
    expect(selected).toHaveAttribute("data-selected", "true");
    expect(selected).toHaveStyle({ minWidth: "44px", minHeight: "44px", backgroundColor: theme.primary });
    expect(screen.getByText("Singles")).toHaveStyle({ color: theme.onPrimary });
    const indicator = screen.getByTestId("courtside-pill-selection");
    expect(selected).toContainElement(indicator);
    expect(indicator).toHaveAttribute("aria-hidden", "true");
    expect(indicator).toHaveAttribute("data-important-for-accessibility", "no-hide-descendants");
    expect(indicator).toHaveStyle({ borderRightWidth: "2px", borderBottomWidth: "2px", borderColor: theme.onPrimary });
    expect(selected).not.toHaveTextContent("✓");
    expect(inactive).not.toHaveTextContent("✓");
    expect(inactive).not.toContainElement(indicator);
    expect(inactive).toHaveAttribute("data-selected", "false");
    expect(inactive).toHaveStyle({ backgroundColor: theme.surface, borderColor: theme.border });
    expect(screen.getByText("Doubles")).toHaveStyle({ color: theme.text });
    expect(disabled).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Indoor" })).toBeNull();
    fireEvent.click(disabled);
    fireEvent.click(selected);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("keeps the decorative selection indicator out of the fallback Pill name", () => {
    render(<ThemeProvider mode={mode}><Pill selected onPress={vi.fn()}>Singles</Pill></ThemeProvider>);
    const pill = screen.getByRole("button", { name: "Singles" });
    expect(pill).not.toHaveAttribute("aria-label");
    expect(pill).toContainElement(screen.getByTestId("courtside-pill-selection"));
    expect(pill.textContent).toBe("Singles");
  });

  it("exposes named tabs and handles selection and empty lists", () => {
    const theme = getTheme(mode);
    const items = [{ id: "play", label: "Play" }, { id: "book", label: "Bookings", badge: "2" }];
    const onChange = vi.fn();
    const fixture = (value: string, entries = items) => <ThemeProvider mode={mode}>
      <Tabs items={entries} value={value} onChange={onChange} accessibilityLabel="Club sections" />
    </ThemeProvider>;
    const { rerender } = render(fixture("play"));
    expect(screen.getByRole("tablist", { name: "Club sections" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Play", selected: true })).toHaveStyle({
      minWidth: "44px", minHeight: "44px", backgroundColor: theme.primary,
    });
    expect(screen.getByText("Play")).toHaveStyle({ color: theme.onPrimary });
    expect(screen.getByText("Play")).toHaveStyle({ textDecorationLine: "underline" });
    expect(screen.getByText("Bookings")).not.toHaveStyle({ textDecorationLine: "underline" });
    const bookings = screen.getByRole("tab", { name: "Bookings 2", selected: false });
    expect(bookings).toHaveStyle({ backgroundColor: theme.surface, borderColor: theme.border });
    expect(screen.getByText("2")).toHaveStyle({ color: theme.text });
    fireEvent.click(bookings);
    expect(onChange).toHaveBeenCalledExactlyOnceWith("book");
    rerender(fixture("book"));
    expect(bookings).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Bookings")).toHaveStyle({ textDecorationLine: "underline" });
    expect(screen.getByText("Play")).not.toHaveStyle({ textDecorationLine: "underline" });
    rerender(fixture("", []));
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it.each([["Modal", Modal], ["Sheet", Sheet]] as const)("provides a modal accessibility boundary and close handlers for %s", (_, Component) => {
    const theme = getTheme(mode);
    const onClose = vi.fn();
    const fixture = (open: boolean) => <ThemeProvider mode={mode}>
      <Component open={open} title="Booking" onClose={onClose} closeLabel={Component === Sheet ? "Dismiss sheet" : undefined}>
        <Text>Contact the club.</Text>
      </Component>
    </ThemeProvider>;
    const { rerender } = render(fixture(false));
    expect(screen.queryByTestId("native-modal")).toBeNull();
    rerender(fixture(true));
    const heading = screen.getByRole("heading", { name: "Booking" });
    const panel = heading.closest('[data-modal="true"]');
    expect(heading).toHaveStyle({ color: theme.text });
    expect(panel).toHaveStyle({ maxWidth: "480px", backgroundColor: theme.surface });
    expect(panel).toHaveTextContent("Contact the club.");
    expect(panel?.parentElement).toHaveStyle({ justifyContent: Component === Sheet ? "flex-end" : "center" });
    const close = screen.getByRole("button", { name: Component === Sheet ? "Dismiss sheet" : "Close" });
    expect(close).toHaveStyle({ minWidth: "44px", minHeight: "44px" });
    fireEvent.click(close);
    fireEvent.keyDown(screen.getByTestId("native-modal"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    rerender(fixture(false));
    expect(screen.queryByTestId("native-modal")).toBeNull();
  });

  it.each([["Modal", Modal], ["Sheet", Sheet]] as const)("moves and restores %s accessibility focus on iOS and Android", async (_, Component) => {
    for (const platform of ["ios", "android"]) {
      Platform.OS = platform;
      vi.clearAllMocks();
      const opener = createRef<HTMLButtonElement>();
      const fixture = (open: boolean) => <ThemeProvider mode={mode}>
        <button ref={opener}>Open booking</button>
        <Component open={open} title="Booking" onClose={vi.fn()} returnFocusRef={opener} />
      </ThemeProvider>;
      const { rerender, unmount } = render(fixture(false));
      expect(AccessibilityInfo.setAccessibilityFocus).not.toHaveBeenCalled();
      rerender(fixture(true));
      expect(findNodeHandle).toHaveBeenNthCalledWith(1, screen.getByRole("heading", { name: "Booking" }));
      expect(AccessibilityInfo.setAccessibilityFocus).toHaveBeenCalledExactlyOnceWith(101);
      rerender(fixture(false));
      if (platform === "android") expect(AccessibilityInfo.setAccessibilityFocus).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(AccessibilityInfo.setAccessibilityFocus).toHaveBeenNthCalledWith(2, 202));
      expect(findNodeHandle).toHaveBeenNthCalledWith(2, opener.current);
      unmount();
    }
  });

  it("skips accessibility focus when a native node handle is unavailable or no return ref is passed", () => {
    const fixture = (open: boolean) => <Modal open={open} title="Booking" onClose={vi.fn()} />;
    vi.mocked(findNodeHandle).mockReturnValueOnce(null);
    const { rerender } = render(fixture(true));
    expect(findNodeHandle).toHaveBeenCalledExactlyOnceWith(screen.getByRole("heading", { name: "Booking" }));
    rerender(fixture(false));
    expect(findNodeHandle).toHaveBeenCalledTimes(1);
    expect(AccessibilityInfo.setAccessibilityFocus).not.toHaveBeenCalled();
  });

  it("focuses modal content on web without asking for a native node handle", () => {
    Platform.OS = "web";
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    render(<Modal open title="Booking" onClose={vi.fn()} />);
    expect(focus.mock.contexts).toContain(screen.getByRole("heading", { name: "Booking" }));
    expect(findNodeHandle).not.toHaveBeenCalled();
  });

  it("labels and sizes native photos and initials, including absent names", () => {
    const theme = getTheme(mode);
    render(<ThemeProvider mode={mode}>
      <Avatar name="Iga Świątek" accessibilityLabel="Iga's avatar" size="sm" />
      <Avatar name="Coco Gauff" src="https://example.com/coco.jpg" size="lg" />
      <Avatar name="" accessibilityLabel="Unknown player" />
    </ThemeProvider>);
    const initials = screen.getByRole("img", { name: "Iga's avatar" });
    expect(initials).toHaveTextContent("IŚ");
    expect(initials).toHaveStyle({ width: "32px", height: "32px", backgroundColor: theme.accent });
    expect(screen.getByText("IŚ")).toHaveStyle({ color: theme.onAccent });
    const photo = screen.getByRole("img", { name: "Coco Gauff" });
    expect(photo).toHaveStyle({ width: "64px", height: "64px" });
    expect(photo).toHaveAttribute("src", "https://example.com/coco.jpg");
    expect(screen.getByRole("img", { name: "Unknown player" })).toHaveTextContent(/^$/);
  });

  it("renders an optional empty-state action and preserves theme contrast", () => {
    const theme = getTheme(mode);
    const onAction = vi.fn();
    const { rerender } = render(<ThemeProvider mode={mode}>
      <EmptyState title="No bookings" description="Book a court to get started." actionLabel="Book" onAction={onAction} icon={<Text>★</Text>} />
    </ThemeProvider>);
    expect(screen.getByRole("heading", { name: "No bookings" }).parentElement).toHaveStyle({ maxWidth: "480px" });
    expect(screen.getByText("★")).toBeInTheDocument();
    expect(screen.getByText("Book a court to get started.")).toHaveStyle({ color: theme.textSecondary });
    const button = screen.getByRole("button", { name: "Book" });
    expect(button).toHaveStyle({ backgroundColor: theme.primary });
    expect(screen.getByText("Book")).toHaveStyle({ color: theme.onPrimary });
    fireEvent.click(button);
    expect(onAction).toHaveBeenCalledTimes(1);
    rerender(<ThemeProvider mode={mode}><EmptyState title="No bookings" actionLabel="Book" /></ThemeProvider>);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Book a court to get started.")).toBeNull();
  });

  it("uses the metric face for ratings and the UI face for the label, tier and qualifier", () => {
    const theme = getTheme(mode);
    const { rerender } = render(<ThemeProvider mode={mode}>
      <RatingBadge rating={1248} tier="Rising" provisional accessibilityLabel="Player rating" />
    </ThemeProvider>);
    expect(screen.getByLabelText("Player rating")).toHaveStyle({ backgroundColor: theme.surface });
    expect(screen.getByText("1248")).toHaveStyle({ fontFamily: "JetBrains Mono", color: theme.text });
    for (const label of ["Elo", "Rising", "Provisional"]) {
      expect(screen.getByText(label)).toHaveStyle({ fontFamily: "Inter", color: theme.textSecondary });
    }
    rerender(<ThemeProvider mode={mode}><RatingBadge rating="Unrated" label="Club rating" /></ThemeProvider>);
    expect(screen.getByText("Unrated")).toBeInTheDocument();
    expect(screen.getByText("Club rating")).toBeInTheDocument();
    expect(screen.queryByText("Provisional")).toBeNull();
  });
});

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
