import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Alert, Badge, Button, Card, Input, ScreenContainer, Text, ThemeProvider, useTheme } from "../web/index.js";
import { getTheme } from "../tokens/index.js";

afterEach(cleanup);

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
