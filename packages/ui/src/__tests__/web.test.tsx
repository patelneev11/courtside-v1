import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Alert, Avatar, Badge, Button, Card, EmptyState, Icon, Input, Logo, Modal, Pill, RatingBadge, ScreenContainer, Sheet, Tabs,
  HudCallout, LeaderboardRow, Progress,
  Text, ThemeProvider, iconNames, useTheme,
} from "../web/index.js";
import { getTheme } from "../tokens/index.js";

afterEach(cleanup);

it("shows labelled progress, leaves an unknown percentage unset and normalizes invalid input", () => {
  render(<><Progress label="Upload" value={50} /><Progress label="Analyze" />
    <Progress label="Over" value={110} /><Progress label="Under" value={-10} /><Progress label="Unknown" value={NaN} /></>);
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

it.each(["light", "dark"] as const)("renders %s HUD measurements and unavailable readings", (mode) => {
  const { hud } = getTheme(mode);
  render(<ThemeProvider mode={mode}>
    <HudCallout label="Knee angle" value={0} unit="°" status="Estimated" />
    <HudCallout label="Racquet speed" unit="m/s" /><HudCallout label="Hip rotation" status="Out of frame" />
  </ThemeProvider>);
  expect(screen.getByText("Knee angle").parentElement).toHaveStyle({ backgroundColor: hud.calloutBg, color: hud.calloutText });
  expect(screen.getByText("0 °").style.fontFamily).toContain("JetBrains Mono");
  expect(screen.getByText("Estimated")).toBeVisible();
  expect(screen.getByText("Not measured")).toBeVisible();
  expect(screen.getByText("Racquet speed").parentElement).not.toHaveTextContent("m/s");
  expect(screen.getByText("Out of frame")).toBeVisible();
});

it("does not display non-finite HUD readings or their units", () => {
  render(<><HudCallout label="Angle" value={NaN} unit="°" />
    <HudCallout label="Speed" value={Infinity} unit="m/s" status="Out of frame" /></>);
  expect(screen.getByText("Not measured")).toBeVisible();
  expect(screen.getByText("Out of frame")).toBeVisible();
  expect(screen.queryByText(/NaN|Infinity|°|m\/s/)).not.toBeInTheDocument();
});

it.each(["light", "dark"] as const)("renders %s leaderboard rows with optional interaction", (mode) => {
  const onPress = vi.fn();
  render(<ThemeProvider mode={mode}>
    <LeaderboardRow rank={3} name="Jamie" metric={1500} delta="+20" badge="Established" isCurrentUser onPress={onPress} />
    <LeaderboardRow rank={4} name="Maya" metric={1400} />
  </ThemeProvider>);
  const row = screen.getByRole("button", { name: "#3, Jamie (You), 1500, +20, Established" });
  expect(row).toHaveStyle({ minHeight: "44px", minWidth: "44px", backgroundColor: getTheme(mode).surface });
  expect(row).toHaveAttribute("data-courtside-leaderboard-row");
  expect(document.body.textContent).toContain("[data-courtside-leaderboard-row]):focus-visible { outline: 2px solid currentColor");
  expect(screen.getByText("1500").style.fontFamily).toContain("JetBrains Mono");
  expect(screen.getByText("Maya")).toBeVisible();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  fireEvent.click(row);
  expect(onPress).toHaveBeenCalledOnce();
});

it("renders hero and kicker typography with pixel tracking", () => {
  render(<><Text variant="hero">Play your match</Text><Text variant="kicker">COURT ONE</Text><Text /></>);
  expect(screen.getByRole("heading", { level: 1 })).toHaveStyle({ fontSize: "56px", fontWeight: "800", letterSpacing: "-1.68px" });
  const kicker = screen.getByText("COURT ONE");
  expect(kicker.tagName).toBe("SPAN");
  expect(kicker).toHaveStyle({ fontSize: "12px", letterSpacing: "1.2px" });
});

it.each(["light", "dark"] as const)("renders %s logo variants with a single accessible name", (mode) => {
  const theme = getTheme(mode);
  render(<ThemeProvider mode={mode}>
    <Logo /><Logo variant="emblem" size="sm" accessibilityLabel="Club emblem" />
    <Logo variant="wordmark" accessibilityLabel="Club name" /><Logo variant="lockup" accessibilityLabel="Club lockup" />
  </ThemeProvider>);
  const full = screen.getByRole("img", { name: "Courtside" });
  expect(full).toHaveStyle({ flexDirection: "column" });
  expect(full.querySelector("path")).toHaveAttribute("fill", theme.primary);
  expect(full.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  const emblem = screen.getByRole("img", { name: "Club emblem" });
  expect(emblem.querySelector("svg")).toHaveAttribute("width", "36");
  expect(emblem).not.toHaveTextContent("courtside");
  const wordmark = screen.getByRole("img", { name: "Club name" });
  expect(wordmark.querySelector("svg")).toBeNull();
  expect(wordmark.firstChild).toHaveStyle({ color: mode === "light" ? theme.accent : theme.text });
  expect(wordmark).toHaveTextContent("courtside");
  expect(screen.getByRole("img", { name: "Club lockup" })).toHaveStyle({ flexDirection: "row" });
});

it("renders all icons decoratively by default and supports a label and styling overrides", () => {
  const { container } = render(<>
    {iconNames.map((name) => <Icon key={name} name={name} />)}
    <Icon name="calendar" size={32} color="red" strokeWidth={2} accessibilityLabel="Calendar" />
  </>);
  const decorative = container.querySelectorAll('svg[aria-hidden="true"]');
  expect(decorative).toHaveLength(iconNames.length);
  expect(new Set(Array.from(decorative, (svg) => svg.querySelector("path")?.getAttribute("d"))).size).toBe(iconNames.length);
  expect(decorative[0]).toHaveAttribute("viewBox", "0 0 24 24");
  expect(decorative[0]).toHaveAttribute("fill", "none");
  expect(decorative[0]).toHaveAttribute("stroke", "currentColor");
  expect(decorative[0]).toHaveAttribute("stroke-width", "1.5");
  const calendar = screen.getByRole("img", { name: "Calendar" });
  expect(calendar).toHaveAttribute("width", "32");
  expect(calendar).toHaveAttribute("stroke-width", "2");
  expect(calendar).toHaveStyle({ color: "rgb(255, 0, 0)" });
});

it("installs component animations with a reduced-motion override", () => {
  const { container } = render(<ThemeProvider mode="light">
    <Card>Club</Card><Button>Book</Button><Pill>Indoor</Pill><Pill onPress={() => {}}>Outdoor</Pill>
    <Modal open={false} title="Booking" onClose={() => {}} />
  </ThemeProvider>);
  expect(container.querySelector("[data-courtside-card]")).toHaveTextContent("Club");
  expect(screen.getByRole("button", { name: "Book" })).toHaveAttribute("data-courtside-button");
  expect(container.querySelectorAll("[data-courtside-pill]")).toHaveLength(2);
  expect(container.querySelector("[data-courtside-modal]")).toBeNull();
  const styles = Array.from(container.querySelectorAll("style"), (style) => style.textContent).join("\n");
  expect(styles).toContain("animation: cs-fade-up");
  expect(styles).toContain("animation: cs-scale-in");
  expect(styles).toMatch(/prefers-reduced-motion: reduce[\s\S]+animation: none;\s+transition: none;/);
});

describe.each(["light", "dark"] as const)("%s Phase 2 web components", (mode) => {
  it("forwards date, autocomplete and the focusable input ref", () => {
    const ref = createRef<HTMLInputElement>();
    const onChange = vi.fn();
    render(<ThemeProvider mode={mode}><Input label="Birthday" type="date" autoComplete="bday" ref={ref} onChangeText={onChange} /></ThemeProvider>);
    const input = screen.getByLabelText("Birthday");
    expect(input).toHaveAttribute("type", "date");
    expect(input).toHaveAttribute("autocomplete", "bday");
    expect(ref.current).toBe(input);
    ref.current?.focus();
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "2000-04-12" } });
    expect(onChange).toHaveBeenCalledExactlyOnceWith("2000-04-12");
  });

  it("distinguishes selected, inactive, disabled and non-interactive pills", () => {
    const theme = getTheme(mode);
    const onPress = vi.fn();
    render(<ThemeProvider mode={mode}>
      <Pill selected accessibilityLabel="Singles filter" onPress={onPress}><Text>Singles</Text></Pill>
      <Pill onPress={onPress}>Doubles</Pill>
      <Pill disabled onPress={onPress}>Unavailable</Pill>
      <Pill>Indoor</Pill>
    </ThemeProvider>);
    const selected = screen.getByRole("button", { name: "Singles filter", pressed: true });
    const inactive = screen.getByRole("button", { name: "Doubles", pressed: false });
    const disabled = screen.getByRole("button", { name: "Unavailable" });
    expect(selected).toHaveStyle({ minWidth: "44px", minHeight: "44px", color: theme.onPrimary, backgroundColor: theme.primary });
    expect(screen.getByText("Singles")).toHaveStyle({ color: theme.onPrimary });
    expect(screen.getByText("✓")).toHaveAttribute("aria-hidden", "true");
    expect(selected).toHaveTextContent("✓");
    expect(inactive).not.toHaveTextContent("✓");
    expect(inactive).toHaveStyle({ color: theme.text, backgroundColor: theme.surface, borderColor: theme.border });
    expect(disabled).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Indoor" })).toBeNull();
    fireEvent.click(disabled);
    fireEvent.click(selected);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("selects and focuses tabs with arrows, Home, End and pointer activation", () => {
    const theme = getTheme(mode);
    const items = [{ id: "play", label: "Play" }, { id: "book", label: "Bookings", badge: "2" }, { id: "profile", label: "Profile" }];
    function Fixture() {
      const [value, setValue] = useState("play");
      return <ThemeProvider mode={mode}><Tabs items={items} value={value} onChange={setValue} accessibilityLabel="Club sections" /></ThemeProvider>;
    }
    render(<Fixture />);
    expect(screen.getByRole("tablist", { name: "Club sections" })).toBeInTheDocument();
    const [play, bookings, profile] = screen.getAllByRole("tab");
    expect(play).toHaveAttribute("tabindex", "0");
    expect(play).toHaveStyle({ minWidth: "44px", minHeight: "44px", color: theme.onPrimary, backgroundColor: theme.primary });
    expect(screen.getByText("Play")).toHaveStyle({ textDecoration: "underline" });
    expect(screen.getByText("Bookings")).not.toHaveStyle({ textDecoration: "underline" });
    expect(bookings).toHaveAccessibleName("Bookings 2");
    expect(bookings).toHaveAttribute("tabindex", "-1");
    expect(bookings).toHaveStyle({ color: theme.text, backgroundColor: theme.surface });
    for (const [from, key, to] of [
      [play, "ArrowLeft", profile], [profile, "ArrowRight", play], [play, "End", profile], [profile, "Home", play],
    ] as const) {
      fireEvent.keyDown(from, { key });
      expect(to).toHaveAttribute("aria-selected", "true");
      expect(to).toHaveFocus();
      expect(from).toHaveAttribute("tabindex", "-1");
    }
    fireEvent.click(bookings);
    expect(bookings).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Bookings")).toHaveStyle({ textDecoration: "underline" });
    expect(screen.getByText("Play")).not.toHaveStyle({ textDecoration: "underline" });
  });

  it("associates tabs with panels and generates stable, distinct default IDs", () => {
    const items = [{ id: "play", label: "Play" }, { id: "book", label: "Bookings", panelId: "existing-panel" }];
    const onChange = vi.fn();
    const fixture = (value: string) => <ThemeProvider mode={mode}>
      <Tabs items={items} value={value} onChange={onChange} idPrefix="club" accessibilityLabel="Club" />
      <div role="tabpanel" id="club-panel-play" aria-labelledby="club-tab-play" />
      <div role="tabpanel" id="existing-panel" aria-labelledby="club-tab-book" />
      <Tabs items={[items[0]]} value="play" onChange={onChange} accessibilityLabel="First default" />
      <Tabs items={[items[0]]} value="play" onChange={onChange} accessibilityLabel="Second default" />
    </ThemeProvider>;
    const { rerender } = render(fixture("play"));
    const [play, bookings, firstDefault, secondDefault] = screen.getAllByRole("tab");
    expect(play.id).toBe("club-tab-play");
    expect(play).toHaveAttribute("aria-controls", screen.getByRole("tabpanel", { name: "Play" }).id);
    expect(bookings.id).toBe("club-tab-book");
    expect(bookings).toHaveAttribute("aria-controls", screen.getByRole("tabpanel", { name: "Bookings" }).id);
    expect(firstDefault.id).toMatch(/.+-tab-play$/);
    expect(secondDefault.id).not.toBe(firstDefault.id);
    const firstId = firstDefault.id;
    rerender(fixture("book"));
    expect(firstDefault.id).toBe(firstId);
    expect(firstDefault).toHaveAttribute("aria-controls", firstId.replace(/-tab-play$/, "-panel-play"));
  });

  it("handles empty tabs and preserves a keyboard entry point for an unknown value", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ThemeProvider mode={mode}><Tabs items={[]} value="" onChange={onChange} /></ThemeProvider>);
    expect(screen.queryByRole("tab")).toBeNull();
    rerender(<ThemeProvider mode={mode}><Tabs items={[{ id: "play", label: "Play" }]} value="missing" onChange={onChange} /></ThemeProvider>);
    const tab = screen.getByRole("tab", { selected: false });
    expect(tab).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(tab, { key: "ArrowDown" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([["Modal", Modal], ["Sheet", Sheet]] as const)("labels and dismisses %s with a native modal dialog", (_, Component) => {
    const theme = getTheme(mode);
    const onClose = vi.fn();
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
      this.querySelector("button")?.focus();
    });
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    });
    const methods = { showModal, close };
    const originalDescriptors = Object.getOwnPropertyDescriptors(HTMLDialogElement.prototype);
    for (const [name, value] of Object.entries(methods)) {
      Object.defineProperty(HTMLDialogElement.prototype, name, { configurable: true, value });
    }
    try {
      const fixture = (open: boolean, showOpener = true) => <ThemeProvider mode={mode}>
        {showOpener && <button type="button">Open booking</button>}
        <Component open={open} onClose={onClose} title="Booking" closeLabel={Component === Sheet ? "Dismiss sheet" : undefined}>
          Contact the club.
        </Component>
      </ThemeProvider>;
      const { rerender } = render(fixture(false));
      expect(screen.queryByRole("dialog")).toBeNull();
      const opener = screen.getByRole("button", { name: "Open booking" });
      opener.focus();
      rerender(fixture(true));
      const dialog = screen.getByRole("dialog", { name: "Booking" });
      expect(showModal).toHaveBeenCalledTimes(1);
      expect(dialog).toHaveAttribute("data-courtside-modal");
      expect(dialog).toHaveAttribute("aria-modal", "true");
      expect(dialog).toHaveStyle({ maxWidth: "480px", color: theme.text, backgroundColor: theme.surface });
      expect(dialog).toHaveTextContent("Contact the club.");
      if (Component === Sheet) expect(dialog).toHaveStyle({ inset: "auto 0 0", borderRadius: "16px 16px 0 0" });
      const button = screen.getByRole("button", { name: Component === Sheet ? "Dismiss sheet" : "Close" });
      expect(button).toHaveStyle({ minWidth: "44px", minHeight: "44px" });
      expect(button).toHaveFocus();
      fireEvent.click(button);
      expect(fireEvent(dialog, new Event("cancel", { cancelable: true }))).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(2);
      rerender(fixture(false));
      expect(close).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(opener).toHaveFocus();

      rerender(fixture(true));
      const focusOpener = vi.spyOn(opener, "focus");
      rerender(fixture(false, false));
      expect(opener).not.toBeInTheDocument();
      expect(focusOpener).not.toHaveBeenCalled();
    } finally {
      cleanup();
      for (const name of Object.keys(methods)) {
        if (originalDescriptors[name]) Object.defineProperty(HTMLDialogElement.prototype, name, originalDescriptors[name]);
        else Reflect.deleteProperty(HTMLDialogElement.prototype, name);
      }
    }
  });

  it("names and sizes avatars and falls back to themed initials without a source", () => {
    const theme = getTheme(mode);
    render(<ThemeProvider mode={mode}>
      <Avatar name="  Iga   Świątek " accessibilityLabel="Iga's avatar" size="sm" />
      <Avatar name="Coco Gauff" src="/coco.jpg" size="lg" />
      <Avatar name="" accessibilityLabel="Unknown player" />
    </ThemeProvider>);
    const initials = screen.getByRole("img", { name: "Iga's avatar" });
    expect(initials).toHaveTextContent("IŚ");
    expect(initials).toHaveStyle({ width: "32px", height: "32px", color: theme.onAccent, backgroundColor: theme.accent });
    const photo = screen.getByRole("img", { name: "Coco Gauff" });
    expect(photo).toHaveAttribute("src", "/coco.jpg");
    expect(photo).toHaveStyle({ width: "64px", height: "64px" });
    expect(screen.getByRole("img", { name: "Unknown player" })).toBeEmptyDOMElement();
  });

  it("shows optional empty-state details and a named primary action only when actionable", () => {
    const theme = getTheme(mode);
    const onAction = vi.fn();
    const { rerender } = render(<ThemeProvider mode={mode}>
      <EmptyState title="No bookings" description="Book a court to get started." actionLabel="Book" onAction={onAction} icon={<span>★</span>} />
    </ThemeProvider>);
    expect(screen.getByRole("heading", { name: "No bookings" }).parentElement).toHaveStyle({ maxWidth: "480px", textAlign: "center" });
    expect(screen.getByText("Book a court to get started.")).toHaveStyle({ color: theme.textSecondary });
    expect(screen.getByText("★").parentElement).toHaveAttribute("aria-hidden", "true");
    const button = screen.getByRole("button", { name: "Book" });
    expect(button).toHaveStyle({ backgroundColor: theme.primary, color: theme.onPrimary });
    fireEvent.click(button);
    expect(onAction).toHaveBeenCalledTimes(1);
    rerender(<ThemeProvider mode={mode}><EmptyState title="No bookings" actionLabel="Book" /></ThemeProvider>);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Book a court to get started.")).toBeNull();
  });

  it("styles the rating as a metric, and labels and qualifier as UI text", () => {
    const theme = getTheme(mode);
    const { rerender } = render(<ThemeProvider mode={mode}>
      <RatingBadge rating={1248} tier="Rising" provisional accessibilityLabel="Player rating" />
    </ThemeProvider>);
    expect(screen.getByRole("group", { name: "Player rating" })).toHaveStyle({ backgroundColor: theme.surface });
    expect(screen.getByText("1248")).toHaveStyle({ color: theme.text });
    expect(screen.getByText("1248").style.fontFamily).toContain("JetBrains Mono");
    for (const label of ["Elo", "Rising", "Provisional"]) {
      expect(screen.getByText(label)).toHaveStyle({ color: theme.textSecondary });
      expect(screen.getByText(label).style.fontFamily).toMatch(/^Inter/);
    }
    rerender(<ThemeProvider mode={mode}><RatingBadge rating="Unrated" label="Club rating" /></ThemeProvider>);
    expect(screen.getByText("Unrated")).toBeInTheDocument();
    expect(screen.getByText("Club rating")).toBeInTheDocument();
    expect(screen.queryByText("Provisional")).toBeNull();
  });
});

describe.each(["light", "dark"] as const)("%s web components", (mode) => {
  it("renders themed layout, accessible headings, metrics, badges, and alerts", () => {
    function ThemeLabel() {
      return <Text variant="caption">{useTheme().background}</Text>;
    }

    render(
      <ThemeProvider mode={mode}>
        <ScreenContainer>
          <Text variant="display">Create your account</Text>
          <Card>
            <Text variant="heading">Player card</Text>
            <Text variant="subheading">Rating</Text>
            <Text variant="body">Current UTR</Text>
            <Text variant="metric">4.25</Text>
            <ThemeLabel />
            <Badge variant="primary">Active</Badge>
            <Badge variant="accent">Player</Badge>
            <Badge>Qualis</Badge>
            <Alert>Email updates are optional.</Alert>
            <Alert variant="success">Profile saved.</Alert>
            <Alert variant="warning">Changes aren't saved.</Alert>
            <Alert variant="error">Couldn't save your profile.</Alert>
          </Card>
        </ScreenContainer>
      </ThemeProvider>,
    );

    const theme = getTheme(mode);
    expect(screen.getByRole("main")).toHaveStyle({ backgroundColor: theme.background });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Create your account");
    expect(screen.getByRole("heading", { level: 2 }).parentElement).toHaveStyle({ backgroundColor: theme.surface });
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("Rating");
    expect(screen.getByText("4.25").style.fontFamily).toContain("JetBrains Mono");
    expect(screen.getByText("Current UTR").style.fontFamily).not.toContain("JetBrains Mono");
    expect(screen.getByText(theme.background)).toBeInTheDocument();
    expect(screen.getByText("Active")).toHaveStyle({ backgroundColor: theme.primary });
    expect(screen.getByText("Player")).toHaveStyle({ backgroundColor: theme.accent });
    expect(screen.getByText("Qualis")).toHaveStyle({ backgroundColor: theme.background });
    expect(screen.getAllByRole("status")).toHaveLength(2);
    expect(screen.getAllByRole("alert")).toHaveLength(2);
  });

  it("handles presses, form submission, loading, and disabled states", () => {
    const onPress = vi.fn();
    const onSubmit = vi.fn((event) => event.preventDefault());
    render(
      <ThemeProvider mode={mode}>
        <form onSubmit={onSubmit}>
          <Button type="submit" size="lg" onPress={onPress}>Create account</Button>
          <Button variant="secondary" onPress={onPress}>Continue</Button>
          <Button loading onPress={onPress}>Saving</Button>
          <Button disabled variant="ghost" onPress={onPress}>Back</Button>
        </form>
      </ThemeProvider>,
    );

    const create = screen.getByRole("button", { name: "Create account" });
    const next = screen.getByRole("button", { name: "Continue" });
    const saving = screen.getByRole("button", { name: /Saving/ });
    const back = screen.getByRole("button", { name: "Back" });
    expect(create).toHaveStyle({ minHeight: "52px", minWidth: "44px" });
    expect(next).toHaveStyle({ minHeight: "44px", backgroundColor: getTheme(mode).accent });
    expect(saving).toBeDisabled();
    expect(saving).toHaveAttribute("aria-busy", "true");
    expect(back).toBeDisabled();
    fireEvent.click(create);
    fireEvent.click(next);
    fireEvent.click(saving);
    fireEvent.click(back);
    expect(onPress).toHaveBeenCalledTimes(2);
    expect(onSubmit).toHaveBeenCalledOnce();
  });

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

  it("forwards explicit accessible names, preferring the shared prop", () => {
    render(
      <ThemeProvider mode={mode}>
        <Button aria-label="Dismiss"><span aria-hidden="true">×</span></Button>
        <Button accessibilityLabel="Account settings" aria-label="Settings">⚙</Button>
      </ThemeProvider>,
    );

    expect(screen.getByRole("button", { name: "Dismiss" })).toHaveAttribute("aria-label", "Dismiss");
    expect(screen.getByRole("button", { name: "Account settings" })).toHaveAttribute("aria-label", "Account settings");
  });

  it("applies the shared alert label on web", () => {
    render(
      <ThemeProvider mode={mode}>
        <Alert variant="error" accessibilityLabel="Could not save."><Text>Save failed</Text></Alert>
      </ThemeProvider>,
    );

    expect(screen.getByRole("alert", { name: "Could not save." })).toHaveTextContent("Save failed");
  });

  it("includes named inputs in native form data", () => {
    render(
      <ThemeProvider mode={mode}>
        <form aria-label="Create account">
          <Input name="email" label="Email" type="email" />
          <Input name="invite" label="Invite code" defaultValue="CLUB" disabled />
        </form>
      </ThemeProvider>,
    );

    const email = screen.getByRole<HTMLInputElement>("textbox", { name: "Email" });
    const form = screen.getByRole<HTMLFormElement>("form", { name: "Create account" });
    expect(new FormData(form).get("email")).toBe("");
    fireEvent.change(email, { target: { value: "ace@example.com" } });
    const data = new FormData(form);
    expect(data.get("email")).toBe("ace@example.com");
    expect(data.has("invite")).toBe(false);
  });

  it("labels fields and handles empty, edited, invalid and disabled inputs", () => {
    const onChangeText = vi.fn();
    render(
      <ThemeProvider mode={mode}>
        <Input label="Email" type="email" required placeholder="you@example.com" onChangeText={onChangeText} />
        <Input label="Password" type="password" helperText="Use eight characters." error="Password is too short." />
        <Input label="Invite code" disabled value="CLUB" />
      </ThemeProvider>,
    );

    const email = screen.getByRole("textbox", { name: "Email" });
    const password = screen.getByLabelText("Password");
    const invite = screen.getByRole("textbox", { name: "Invite code" });
    expect(email).toHaveValue("");
    expect(email).toBeRequired();
    expect(email).toHaveAttribute("type", "email");
    expect(email).toHaveAttribute("placeholder", "you@example.com");
    expect(email).not.toHaveAttribute("aria-invalid");
    expect(email).not.toHaveAttribute("aria-describedby");
    expect(email).toHaveStyle({ minHeight: "44px", minWidth: "44px" });
    fireEvent.change(email, { target: { value: "ace@example.com" } });
    expect(onChangeText).toHaveBeenCalledWith("ace@example.com");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAccessibleDescription("Use eight characters. Password is too short.");
    expect(screen.getByRole("alert")).toHaveTextContent("Password is too short.");
    expect(invite).toBeDisabled();
    expect(invite).toHaveValue("CLUB");
  });
});
