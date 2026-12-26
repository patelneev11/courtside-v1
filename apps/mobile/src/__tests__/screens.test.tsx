import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../App";
import { clearAccessToken, readAccessToken, storeAccessToken } from "../api/session-storage";
import { account, apiError, dateOfBirth, login, session } from "./auth-fixtures";

vi.mock("../api/session-storage", () => ({
  readAccessToken: vi.fn(), storeAccessToken: vi.fn(), clearAccessToken: vi.fn(),
}));
vi.mock("@expo-google-fonts/inter", () => ({
  Inter_400Regular: 1,
  Inter_600SemiBold: 2,
  Inter_700Bold: 3,
  useFonts: () => [true, null],
}));
vi.mock("expo-status-bar", () => ({ StatusBar: () => null }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: PropsWithChildren) => children,
  SafeAreaView: ({ children }: PropsWithChildren) => <div style={{ flex: 1 }}>{children}</div>,
}));

const fetchMock = vi.fn<typeof fetch>();
const password = "tennis-password";
const button = (name: string) => screen.getByRole("button", { name });
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(`${label}, required`);
const fill = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const pressEnter = (label: string) => fireEvent.keyDown(field(label), { key: "Enter", code: "Enter" });
const role = (name: RegExp) => screen.getByRole("radio", { name });

async function openForm(action: "Create account" | "Sign in") {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: action }));
}

beforeEach(() => {
  vi.mocked(readAccessToken).mockResolvedValue(null);
  vi.mocked(clearAccessToken).mockResolvedValue(undefined);
  vi.mocked(storeAccessToken).mockResolvedValue(undefined);
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("light"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(),
  })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("mobile authentication", () => {
  it("opens with a signed-out Welcome after checking storage, without sending an anonymous request", async () => {
    render(<App />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
    expect(await screen.findByRole("button", { name: "Create account" })).toBeTruthy();
    expect(screen.getByText("Book courts, lessons and classes near you.")).toBeTruthy();
    expect(button("Sign in")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("restores a saved bearer session", async () => {
    vi.mocked(readAccessToken).mockResolvedValue(login.accessToken);
    fetchMock.mockResolvedValueOnce(Response.json({ ...session, account: { ...account, roles: ["player"] } }));
    render(<App />);
    expect(await screen.findByText(account.email)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Player Setup" }));
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/session$/), expect.objectContaining({
      headers: { Accept: "application/json", Authorization: "Bearer test-session" },
    }));
  });

  it("clears a rejected stored token and shows the normal Welcome screen", async () => {
    vi.mocked(readAccessToken).mockResolvedValue(login.accessToken);
    fetchMock.mockResolvedValueOnce(apiError("UNAUTHENTICATED", 401));
    await openForm("Sign in");
    expect(clearAccessToken).toHaveBeenCalledOnce();
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
  });

  it("retains a saved token on transient session failure and allows retry", async () => {
    vi.mocked(readAccessToken).mockResolvedValue(login.accessToken);
    fetchMock.mockResolvedValueOnce(apiError("UNAVAILABLE", 503));
    fetchMock.mockResolvedValueOnce(Response.json(session));
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toBe("We couldn't check your session. Try again.");
    expect(button("Create account")).toBeTruthy();
    expect(clearAccessToken).not.toHaveBeenCalled();
    fireEvent.click(button("Try again"));
    expect(await screen.findByText(account.email)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns to Welcome if the logout session is already invalid", async () => {
    vi.mocked(readAccessToken).mockResolvedValue(login.accessToken);
    fetchMock.mockResolvedValueOnce(Response.json(session));
    fetchMock.mockResolvedValueOnce(apiError("UNAUTHENTICATED", 401));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("button", { name: "Create account" })).toBeTruthy();
    expect(clearAccessToken).toHaveBeenCalledOnce();
  });

  it("validates an empty sign-up, focuses the name and revalidates subsequent edits", async () => {
    await openForm("Create account");
    fireEvent.click(button("Create account"));
    expect(screen.getByText("Enter your name.")).toBeTruthy();
    expect(screen.getByText("Enter an email address, like name@example.com.")).toBeTruthy();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
    expect(screen.getByText("Enter your date of birth.")).toBeTruthy();
    expect(screen.getByText("Choose player or coach.")).toBeTruthy();
    expect(screen.queryByLabelText(/confirm password/i)).toBeNull();
    expect(document.activeElement).toBe(field("Name"));
    fill("Name", account.name ?? "");
    expect(screen.queryByText("Enter your name.")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("wires autofill and Next/Done on sign-up and supports roving keyboard role selection", async () => {
    await openForm("Create account");
    expect(field("Name").getAttribute("autocomplete")).toBe("name");
    expect(field("Email").getAttribute("autocomplete")).toBe("email");
    expect(field("Password").getAttribute("autocomplete")).toBe("new-password");
    expect(field("Name").getAttribute("enterkeyhint")).toBe("next");
    expect(field("Email").getAttribute("enterkeyhint")).toBe("next");
    expect(field("Password").getAttribute("enterkeyhint")).toBe("next");
    expect(field("Date of birth").getAttribute("enterkeyhint")).toBe("done");
    pressEnter("Name");
    expect(document.activeElement).toBe(field("Email"));
    pressEnter("Email");
    expect(document.activeElement).toBe(field("Password"));
    pressEnter("Password");
    expect(document.activeElement).toBe(field("Date of birth"));

    fill("Name", account.name ?? "");
    fill("Email", account.email);
    fill("Password", password);
    fill("Date of birth", dateOfBirth);
    pressEnter("Date of birth");
    const player = role(/I'm a player/);
    const coach = role(/I'm a coach/);
    expect(document.activeElement).toBe(player);
    expect(player.tabIndex).toBe(0);
    expect(coach.tabIndex).toBe(-1);
    fireEvent.keyDown(player, { key: "ArrowDown" });
    expect(document.activeElement).toBe(coach);
    expect(coach.getAttribute("aria-checked")).toBe("true");
    expect(coach.tabIndex).toBe(0);
    expect(player.tabIndex).toBe(-1);
    expect(within(coach).getByText(/Selected/)).toBeTruthy();
    expect(getComputedStyle(coach).minWidth).toBe("44px");
    expect(getComputedStyle(coach).minHeight).toBe("44px");
    fireEvent.keyDown(coach, { key: "ArrowRight" });
    expect(document.activeElement).toBe(player);
    expect(player.getAttribute("aria-checked")).toBe("true");
  });

  it.each([" ", "Spacebar"])("selects the focused role with the %j key", async (key) => {
    await openForm("Create account");
    const player = role(/I'm a player/);
    const coach = role(/I'm a coach/);
    player.focus();
    expect(player.getAttribute("aria-checked")).toBe("false");
    expect(fireEvent.keyDown(player, { key })).toBe(false);
    expect(player.getAttribute("aria-checked")).toBe("true");
    expect(coach.getAttribute("aria-checked")).toBe("false");
    expect(document.activeElement).toBe(player);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("submits the selected role, maps account errors and opens setup after signup", async () => {
    const response = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(response.promise);
    await openForm("Create account");
    fill("Name", ` ${account.name} `);
    fill("Email", account.email);
    fill("Password", password);
    fill("Date of birth", dateOfBirth);
    fireEvent.click(role(/I'm a coach/));
    fireEvent.click(button("Create account"));
    expect(button("Creating account").getAttribute("aria-disabled")).toBe("true");
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/signup$/), expect.objectContaining({
      body: JSON.stringify({ name: account.name, email: account.email, password, role: "coach", dateOfBirth }),
    }));
    response.resolve(apiError("EMAIL_IN_USE", 409));
    expect((await screen.findByRole("alert")).textContent).toBe("We couldn't create an account with that email. Try signing in or use another email.");
    expect(button("Create account").getAttribute("aria-disabled")).not.toBe("true");

    fetchMock.mockResolvedValueOnce(apiError("VALIDATION_ERROR", 400, { fieldErrors: { email: ["Bad internal data"] } }));
    fireEvent.click(button("Create account"));
    expect(await screen.findByText("Enter an email address, like name@example.com.")).toBeTruthy();
    expect(document.activeElement).toBe(field("Email"));
    expect(screen.queryByText("Bad internal data")).toBeNull();
    fill("Email", "new@example.com");
    expect(screen.queryByText("Enter an email address, like name@example.com.")).toBeNull();

    fetchMock.mockResolvedValueOnce(Response.json({ ...account, email: "new@example.com" }, { status: 201 }));
    fireEvent.click(button("Create account"));
    const setup = await screen.findByRole("heading", { name: "Coach Setup" });
    expect(document.activeElement).toBe(setup);
    expect(screen.getByText("Account created. Sign in to continue setting up your profile.")).toBeTruthy();
    expect(screen.getByText("new@example.com")).toBeTruthy();
    expect(storeAccessToken).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    fireEvent.click(button("Back to Welcome"));
    expect(await screen.findByRole("button", { name: "Create account" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("switches between the two forms", async () => {
    await openForm("Create account");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Create your account" }));
    fireEvent.click(button("Already have an account? Sign in"));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Sign in" }));
    fireEvent.click(button("New to Courtside? Create account"));
    expect(screen.getByText("Create your account")).toBeTruthy();
  });

  it("validates signup password bounds and birth date before submitting", async () => {
    await openForm("Create account");
    fill("Name", account.name ?? "");
    fill("Email", account.email);
    fill("Date of birth", "2001-02-29");
    fireEvent.click(role(/I'm a player/));
    for (const length of [11, 129]) {
      fill("Password", "a".repeat(length));
      fireEvent.click(button("Create account"));
      expect(document.activeElement).toBe(field("Password"));
    }
    fill("Password", "a".repeat(12));
    fireEvent.click(button("Create account"));
    expect(document.activeElement).toBe(field("Date of birth"));
    expect(screen.getByText("Enter a valid date in YYYY-MM-DD format.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    fill("Date of birth", "9999-01-01");
    fireEvent.click(button("Create account"));
    expect(screen.getByText("Date of birth can't be in the future.")).toBeTruthy();
    expect(document.activeElement).toBe(field("Date of birth"));
    expect(fetchMock).not.toHaveBeenCalled();

    fill("Password", "a".repeat(128));
    fill("Date of birth", dateOfBirth);
    fetchMock.mockResolvedValueOnce(Response.json({ ...account, roles: ["player"] }, { status: 201 }));
    fireEvent.click(button("Create account"));
    expect(await screen.findByRole("heading", { name: "Player Setup" })).toBeTruthy();
    fireEvent.click(button("Sign in to continue"));
    expect(field("Email").value).toBe(account.email);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Sign in" }));
  });

  it("ends signup after an age rejection and does not reopen the form from sign-in", async () => {
    await openForm("Create account");
    fill("Name", account.name ?? "");
    fill("Email", account.email);
    fill("Password", password);
    fill("Date of birth", dateOfBirth);
    fireEvent.click(role(/I'm a player/));
    fetchMock.mockResolvedValueOnce(apiError("AGE_INELIGIBLE", 403));
    fireEvent.click(button("Create account"));
    expect((await screen.findByRole("alert")).textContent).toBe("You must be at least 13 to create a Courtside account.");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Sign-up unavailable" }));
    expect(screen.queryByLabelText("Date of birth, required")).toBeNull();
    expect(screen.queryByLabelText("Password, required")).toBeNull();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
    fireEvent.click(button("Go to Sign in"));
    fireEvent.click(button("New to Courtside? Create account"));
    expect(screen.getByRole("heading", { name: "Sign-up unavailable" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("offers a player signup with the same birth date when the coach role is ineligible", async () => {
    await openForm("Create account");
    fill("Name", account.name ?? "");
    fill("Email", account.email);
    fill("Password", password);
    fill("Date of birth", dateOfBirth);
    fireEvent.click(role(/I'm a coach/));
    fetchMock.mockResolvedValueOnce(apiError("ROLE_INELIGIBLE", 403));
    fireEvent.click(button("Create account"));
    expect((await screen.findByRole("alert")).textContent).toBe("You must be at least 18 to create a coach account.");
    fireEvent.click(button("Sign up as a player"));
    expect(screen.queryByRole("alert")).toBeNull();
    const player = role(/I'm a player/);
    expect(player.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(player);
    expect(field("Date of birth").value).toBe(dateOfBirth);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(Response.json({ ...account, roles: ["player"] }, { status: 201 }));
    fireEvent.click(button("Create account"));
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(/\/signup$/), expect.objectContaining({
      body: JSON.stringify({ name: account.name, email: account.email, password, role: "player", dateOfBirth }),
    }));
    expect(await screen.findByRole("heading", { name: "Player Setup" })).toBeTruthy();
  });

  it("validates sign-in, clears and focuses the rejected password, then signs in and out", async () => {
    await openForm("Sign in");
    expect(field("Password").getAttribute("autocomplete")).toBe("current-password");
    expect(field("Password").getAttribute("enterkeyhint")).toBe("done");
    fill("Email", "invalid");
    fireEvent.click(button("Sign in"));
    expect(screen.getByText("Enter an email address, like name@example.com.")).toBeTruthy();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
    expect(document.activeElement).toBe(field("Email"));
    expect(fetchMock).not.toHaveBeenCalled();

    fill("Email", account.email);
    pressEnter("Email");
    expect(document.activeElement).toBe(field("Password"));
    fill("Password", password);
    const response = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(response.promise);
    pressEnter("Password");
    expect(button("Signing in").getAttribute("aria-disabled")).toBe("true");
    response.resolve(apiError("INVALID_CREDENTIALS", 401));
    expect((await screen.findByRole("alert")).textContent).toBe("Email or password is incorrect.");
    expect(field("Email").value).toBe(account.email);
    expect(field("Password").value).toBe("");
    expect(document.activeElement).toBe(field("Password"));

    fill("Password", password);
    fetchMock.mockResolvedValueOnce(Response.json(login));
    fireEvent.click(button("Sign in"));
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(/\/login$/), expect.objectContaining({
      body: JSON.stringify({ email: account.email, password, transport: "bearer" }),
    }));
    expect(await screen.findByText(account.name ?? "")).toBeTruthy();
    expect(screen.getByText(account.email)).toBeTruthy();
    expect(screen.getByText("Coach")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Coach Setup" }));
    expect(storeAccessToken).toHaveBeenCalledWith(login.accessToken);

    fetchMock.mockResolvedValueOnce(Response.json({ status: "ok" }));
    fireEvent.click(button("Sign out"));
    expect((await screen.findByRole("alert")).textContent).toBe("Something went wrong. Try again.");
    expect(screen.getByText(account.email)).toBeTruthy();
    expect(clearAccessToken).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fireEvent.click(button("Sign out"));
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(/\/logout$/), expect.objectContaining({
      headers: { Accept: "application/json", Authorization: "Bearer test-session" },
    }));
    await waitFor(() => expect(screen.getByText("Book courts, lessons and classes near you.")).toBeTruthy());
    expect(clearAccessToken).toHaveBeenCalledOnce();
  });

  it("shows friendly rate-limit copy without clearing the password", async () => {
    await openForm("Sign in");
    fill("Email", account.email);
    fill("Password", password);
    fetchMock.mockResolvedValueOnce(apiError("RATE_LIMITED", 429));
    fireEvent.click(button("Sign in"));
    expect((await screen.findByRole("alert")).textContent).toBe("Too many attempts. Wait a few minutes and try again.");
    expect(field("Password").value).toBe(password);
  });

  it("switches between Day and Night Session colors", async () => {
    await openForm("Create account");
    const input = field("Email");
    expect(getComputedStyle(input).backgroundColor).toBe("rgb(249, 249, 247)");
    fireEvent.click(button("Night Session"));
    expect(getComputedStyle(input).backgroundColor).toBe("rgb(17, 19, 21)");
    fireEvent.click(button("Day Session"));
    expect(getComputedStyle(input).backgroundColor).toBe("rgb(249, 249, 247)");
  });
});
