import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../App";
import type { CoachProfile, Entitlements, PlayerProfile } from "../api/profiles";
import { clearAccessToken, readAccessToken, storeAccessToken } from "../api/session-storage";
import { cookieSession } from "../api/client";
import { TennisBag } from "../screens/TennisBag";
import { account, apiError, dateOfBirth, login, session } from "./auth-fixtures";

vi.mock("../api/session-storage", () => ({
  readAccessToken: vi.fn(), storeAccessToken: vi.fn(), clearAccessToken: vi.fn(),
}));
vi.mock("@expo-google-fonts/inter", () => ({
  Inter_400Regular: 1,
  Inter_600SemiBold: 2,
  Inter_700Bold: 3,
  Inter_800ExtraBold: 5,
  useFonts: () => [true, null],
}));
vi.mock("expo-status-bar", () => ({ StatusBar: () => null }));
vi.mock("expo-secure-store", () => ({ getItemAsync: vi.fn(), setItemAsync: vi.fn() }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: PropsWithChildren) => children,
  SafeAreaView: ({ children }: PropsWithChildren) => <div style={{ flex: 1 }}>{children}</div>,
}));

vi.mock("../screens/HomeScreen", async (importOriginal) => ({
  ...await importOriginal<typeof import("../screens/HomeScreen")>(),
  HomeScreen: () => null,
}));

// Signing in serves an ace (about 1.2s) before the app opens.
configure({ asyncUtilTimeout: 4000 });

const fetchMock = vi.fn<typeof fetch>();
const password = "tennis-password";
const button = (name: string) => screen.getByRole("button", { name });
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label === "Name" ? "Name (optional)" : `${label}, required`);
const fill = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const pressEnter = (label: string) => fireEvent.keyDown(field(label), { key: "Enter", code: "Enter" });
const role = (name: RegExp) => screen.getByRole("radio", { name });
const tab = (name: string) => screen.getByRole("tab", { name });
function openSection(name: "Challenges" | "AI Coach" | "Profile") {
  fireEvent.click(tab("More"));
  fireEvent.click(screen.getByRole("button", { name }));
}
const profileField = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const fillProfile = (name: string, value: string) => fireEvent.change(profileField(name), { target: { value } });
const playerProfile: PlayerProfile = {
  userId: account.id, displayName: "Court Player", selfReportedUtr: 5.25, selfReportedNtrp: 3.5, dominantHand: "right",
  backhandStyle: "two_handed", preferredSurface: "hard", homeCity: "Cambridge", homeState: "MA",
  homeZip: "02139", homeRadiusMiles: 15, courtsideRating: 1500.2, ratingConfidence: "provisional", subscriptionTier: "masters",
  createdAt: account.createdAt, updatedAt: account.updatedAt,
};
const coachProfile: CoachProfile = {
  userId: account.id, displayName: "Court Coach", homeCity: "Cambridge", homeState: "MA", isPublic: false,
  bio: "Club coach", hourlyRateCents: 6000, certifications: ["PTR", "USPTA"], playingBackground: "College tennis",
  subscriptionTier: "starter_coach", createdAt: account.createdAt, updatedAt: account.updatedAt,
};
const entitlements: Entitlements = {
  playerMembership: { tier: "masters", billing: { provider: null, trialEndsAt: null } },
  coachMembership: null,
  grantedEntitlements: [],
};

function restoreAccount(overrides = { roles: ["player"] } as Partial<typeof account>) {
  vi.mocked(readAccessToken).mockResolvedValue(login.accessToken);
  fetchMock.mockResolvedValueOnce(Response.json({ ...session, account: { ...account, ...overrides } }));
}

/** Web sign-in: the login CSRF token, then a cookie session with no bearer token. */
function mockWebSignIn(next = session) {
  fetchMock.mockResolvedValueOnce(Response.json({ csrfToken: "boot" }));
  fetchMock.mockResolvedValueOnce(Response.json({ transport: "cookie", session: { ...next, csrfToken: "csrf" } }));
}

function fillBirthDate(value: string) {
  const [year, month, day] = value.split("-");
  fill("Month", String(Number(month)));
  fill("Day", String(Number(day)));
  fill("Year", year);
}

function chooseRole(selected: "player" | "coach") {
  fireEvent.click(role(new RegExp(`I'm a ${selected}`)));
  fireEvent.click(button("Continue"));
  acceptTerms();
}

function acceptTerms() {
  const box = screen.queryByRole("checkbox", { name: "I accept the Terms and Privacy Policy" });
  if (box?.getAttribute("aria-checked") === "false") fireEvent.click(box);
}

async function openRoleSelection() {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Create account" }));
}

async function openForm(action: "Create account" | "Sign in", selected: "player" | "coach" = "player") {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: action === "Sign in" ? "Get on court" : action }));
  if (action === "Create account") chooseRole(selected);
}

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_TERMS_VERSION", "2026-12-v1");
  vi.mocked(readAccessToken).mockResolvedValue(null);
  vi.mocked(clearAccessToken).mockResolvedValue(undefined);
  vi.mocked(storeAccessToken).mockResolvedValue(undefined);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    /\/api\/v1\/(clubs|safety\/blocks)(?:\?|$)/.test(String(input))
      ? Promise.resolve(Response.json({ items: [], nextCursor: null })) : fetchMock(input, init));
  localStorage.clear();
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("light"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(),
  })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("mobile authentication", () => {
  it("restores the cookie session after a Google redirect, without a bearer token", async () => {
    vi.mocked(readAccessToken).mockResolvedValue(cookieSession);
    fetchMock.mockResolvedValueOnce(Response.json({ ...session, account: { ...account, roles: ["player"] }, csrfToken: "c" }));
    fetchMock.mockResolvedValueOnce(apiError("PROFILE_NOT_FOUND", 404));
    render(<App />);
    expect(await screen.findByText(account.email)).toBeTruthy();
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.credentials).toBe("include");
    expect(init?.headers).toEqual({ Accept: "application/json" });
  });

  it("opens with a signed-out Welcome after checking storage, without sending an anonymous request", async () => {
    render(<App />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
    expect(await screen.findByRole("button", { name: "Create account" })).toBeTruthy();
    expect(screen.getByText("Interactive prototype · sample data only", { exact: false })).toBeTruthy();
    expect(button("Get on court")).toBeTruthy();
    const heading = within(screen.getByRole("main")).getByRole("heading", { level: 1, name: /Tennis\s*lives\s*here\./ });
    expect(screen.getAllByRole("heading", { level: 1 })).toEqual([heading]);
    expect(document.activeElement).not.toBe(heading);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("restores a saved bearer session", async () => {
    vi.mocked(readAccessToken).mockResolvedValue(login.accessToken);
    fetchMock.mockResolvedValueOnce(Response.json({ ...session, account: { ...account, roles: ["player"] } }));
    fetchMock.mockResolvedValueOnce(apiError("PROFILE_NOT_FOUND", 404));
    render(<App />);
    expect(await screen.findByText(account.email)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Player Setup" })));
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
    fetchMock.mockResolvedValueOnce(apiError("PROFILE_NOT_FOUND", 404));
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toBe("We couldn't check your session. Try again.");
    expect(button("Create account")).toBeTruthy();
    expect(clearAccessToken).not.toHaveBeenCalled();
    fireEvent.click(button("Try again"));
    expect(await screen.findByText(account.email)).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Skip for now" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns to Welcome if the logout session is already invalid", async () => {
    vi.mocked(readAccessToken).mockResolvedValue(login.accessToken);
    fetchMock.mockImplementation(async (input, init) => {
      const endpoint = `${init?.method ?? "GET"} ${new URL(String(input)).pathname}`;
      switch (endpoint) {
        case "GET /api/v1/auth/session": return Response.json(session);
        case "GET /api/v1/profiles/coach/me": return apiError("PROFILE_NOT_FOUND", 404);
        case "POST /api/v1/auth/logout": return apiError("UNAUTHENTICATED", 401);
        default: throw new Error(`Unexpected request: ${endpoint}`);
      }
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("button", { name: "Create account" })).toBeTruthy();
    expect(clearAccessToken).toHaveBeenCalledOnce();
  });

  it("submits sign-up only once the displayed Terms version is accepted", async () => {
    await openForm("Create account");
    fill("Email", account.email);
    fill("Password", password);
    fillBirthDate(dateOfBirth);
    expect(screen.getByText("Terms of Service and Privacy Policy, version 2026-12-v1.")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(button("Create account").getAttribute("aria-disabled")).toBe("true");
    pressEnter("Year");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps sign-up closed when no Terms version is configured", async () => {
    vi.stubEnv("EXPO_PUBLIC_TERMS_VERSION", "");
    await openForm("Create account");
    expect(screen.getByText(/until the Terms of Service are published/)).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(button("Create account").getAttribute("aria-disabled")).toBe("true");
  });

  it("validates an empty sign-up, focuses the email and revalidates subsequent edits", async () => {
    await openForm("Create account");
    fireEvent.click(button("Create account"));
    expect(screen.getByText("Enter an email address, like name@example.com.")).toBeTruthy();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
    expect(screen.getByText("Enter your date of birth.")).toBeTruthy();
    expect(screen.queryByLabelText(/confirm password/i)).toBeNull();
    expect(document.activeElement).toBe(field("Email"));
    fill("Email", account.email);
    expect(screen.queryByText("Enter an email address, like name@example.com.")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("wires autofill and Next/Done on sign-up", async () => {
    await openForm("Create account");
    expect(field("Name").getAttribute("autocomplete")).toBe("name");
    expect(field("Email").getAttribute("autocomplete")).toBe("email");
    expect(field("Password").getAttribute("autocomplete")).toBe("new-password");
    expect(field("Name").getAttribute("enterkeyhint")).toBe("next");
    expect(field("Email").getAttribute("enterkeyhint")).toBe("next");
    expect(field("Password").getAttribute("enterkeyhint")).toBe("next");
    expect(field("Month").getAttribute("autocomplete")).toBe("bday-month");
    expect(field("Day").getAttribute("autocomplete")).toBe("bday-day");
    expect(field("Year").getAttribute("autocomplete")).toBe("bday-year");
    expect(field("Year").getAttribute("enterkeyhint")).toBe("done");
    pressEnter("Name");
    expect(document.activeElement).toBe(field("Email"));
    pressEnter("Email");
    expect(document.activeElement).toBe(field("Password"));
    pressEnter("Password");
    expect(document.activeElement).toBe(field("Month"));
    pressEnter("Month");
    expect(document.activeElement).toBe(field("Day"));
    pressEnter("Day");
    expect(document.activeElement).toBe(field("Year"));
    pressEnter("Year");
    expect(document.activeElement).toBe(field("Email"));
  });

  it("supports roving keyboard role selection and returns to Welcome", async () => {
    await openRoleSelection();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Choose role" }));
    expect(button("Continue").getAttribute("aria-disabled")).toBe("true");
    const player = role(/I'm a player/);
    const coach = role(/I'm a coach/);
    player.focus();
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
    fireEvent.click(button("Back to Welcome"));
    expect(button("Create account")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /Tennis\s*lives\s*here\./ }));
  });

  it.each([" ", "Spacebar"])("selects the focused role with the %j key", async (key) => {
    await openRoleSelection();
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
    await openForm("Create account", "coach");
    fill("Name", ` ${account.name} `);
    fill("Email", account.email);
    fill("Password", password);
    fillBirthDate(dateOfBirth);
    const create = button("Create account");
    act(() => {
      fireEvent.click(create);
      fireEvent.click(create);
    });
    expect(button("Creating account").getAttribute("aria-disabled")).toBe("true");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/signup$/), expect.objectContaining({
      body: JSON.stringify({ name: account.name, email: account.email, password, role: "coach", dateOfBirth }),
    }));
    await act(async () => { response.resolve(apiError("EMAIL_IN_USE", 409)); });
    expect(screen.getByRole("alert").textContent).toBe("We couldn't create an account with that email. Try signing in or use another email.");
    expect(button("Create account").getAttribute("aria-disabled")).not.toBe("true");

    fetchMock.mockResolvedValueOnce(apiError("VALIDATION_ERROR", 400, { fieldErrors: { email: ["Bad internal data"] } }));
    await act(async () => { fireEvent.click(button("Create account")); });
    expect(screen.getByText("Enter an email address, like name@example.com.")).toBeTruthy();
    expect(document.activeElement).toBe(field("Email"));
    expect(screen.queryByText("Bad internal data")).toBeNull();
    fill("Email", "new@example.com");
    expect(screen.queryByText("Enter an email address, like name@example.com.")).toBeNull();

    fetchMock.mockResolvedValueOnce(Response.json({ ...account, email: "new@example.com" }, { status: 201 }));
    await act(async () => { fireEvent.click(button("Create account")); });
    const setup = within(screen.getByRole("main")).getByRole("heading", { name: "Coach Setup", level: 1 });
    expect(document.activeElement).toBe(setup);
    expect(screen.getAllByRole("heading", { level: 1 })).toEqual([setup]);
    expect(screen.getByRole("heading", { name: account.name!, level: 2 })).toBeTruthy();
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
    expect(screen.getAllByRole("heading", { level: 1 })).toEqual([
      within(screen.getByRole("main")).getByRole("heading", { level: 1, name: "Create your account" }),
    ]);
    fireEvent.click(button("Already have an account? Sign in"));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Sign in" }));
    expect(screen.getAllByRole("heading", { level: 1 })).toEqual([
      within(screen.getByRole("main")).getByRole("heading", { level: 1, name: "Sign in" }),
    ]);
    fireEvent.click(button("New to Courtside? Create account"));
    expect(screen.getByRole("heading", { name: "Choose role" })).toBeTruthy();
    chooseRole("player");
    expect(screen.getByText("Create your account")).toBeTruthy();
  });

  it("validates signup password bounds and birth date before submitting", async () => {
    await openForm("Create account");
    fill("Name", account.name ?? "");
    fill("Email", account.email);
    fillBirthDate("2001-02-29");
    for (const length of [11, 129]) {
      fill("Password", "a".repeat(length));
      fireEvent.click(button("Create account"));
      expect(document.activeElement).toBe(field("Password"));
    }
    fill("Password", "a".repeat(12));
    fireEvent.click(button("Create account"));
    expect(document.activeElement).toBe(field("Month"));
    expect(screen.getByText("Enter a valid month, day and four-digit year.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    fillBirthDate("9999-01-01");
    fireEvent.click(button("Create account"));
    expect(screen.getByText("Date of birth can't be in the future.")).toBeTruthy();
    expect(document.activeElement).toBe(field("Month"));
    expect(fetchMock).not.toHaveBeenCalled();

    fill("Password", "a".repeat(128));
    fillBirthDate(dateOfBirth);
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
    fillBirthDate(dateOfBirth);
    fetchMock.mockResolvedValueOnce(apiError("AGE_INELIGIBLE", 403));
    fireEvent.click(button("Create account"));
    expect((await screen.findByRole("alert")).textContent).toBe("You must be at least 13 to create a Courtside account.");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Sign-up unavailable" })));
    expect(screen.queryByLabelText("Month, required")).toBeNull();
    expect(screen.queryByLabelText("Password, required")).toBeNull();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
    fireEvent.click(button("Go to Sign in"));
    fireEvent.click(button("New to Courtside? Create account"));
    expect(screen.getByRole("heading", { name: "Sign-up unavailable" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("offers a player signup with an empty form when the coach role is ineligible", async () => {
    await openForm("Create account", "coach");
    fill("Name", account.name ?? "");
    fill("Email", account.email);
    fill("Password", password);
    fillBirthDate(dateOfBirth);
    fetchMock.mockResolvedValueOnce(apiError("ROLE_INELIGIBLE", 403));
    fireEvent.click(button("Create account"));
    expect((await screen.findByRole("alert")).textContent).toBe("You must be at least 18 to create a coach account.");
    fireEvent.click(button("Sign up as a player"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Signing up as a player.")).toBeTruthy();
    for (const label of ["Name", "Email", "Password", "Month", "Day", "Year"]) expect(field(label).value).toBe("");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fill("Name", account.name ?? "");
    fill("Email", account.email);
    fill("Password", password);
    fillBirthDate(dateOfBirth);
    acceptTerms();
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
    fireEvent.click(button("Ace it"));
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
    mockWebSignIn();
    fetchMock.mockResolvedValueOnce(apiError("PROFILE_NOT_FOUND", 404));
    fireEvent.click(button("Ace it"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/login$/), expect.objectContaining({
      credentials: "include", body: JSON.stringify({ email: account.email, password, transport: "cookie" }),
    })));
    expect((await screen.findByLabelText<HTMLInputElement>("Display name, required")).value).toBe(account.name);
    expect(screen.getByText(account.email)).toBeTruthy();
    expect(screen.getByText("Coach")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Coach Setup" }));
    expect(storeAccessToken).toHaveBeenCalledWith(cookieSession);

    // A revocation the server refuses still signs this device out.
    fetchMock.mockResolvedValueOnce(apiError("UNAVAILABLE", 503));
    fireEvent.click(button("Sign out"));
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(/\/logout$/), expect.objectContaining({
      credentials: "include", headers: { Accept: "application/json", "X-CSRF-Token": "csrf" },
    }));
    await waitFor(() => expect(screen.getByRole("heading", { name: /Tennis\s*lives\s*here\./ })).toBeTruthy());
    expect(clearAccessToken).toHaveBeenCalledOnce();

    // The cookie may still be live, so the person is told and the retry revokes it.
    expect(screen.getByRole("alert").textContent).toContain("may still be signed in");
    fetchMock.mockResolvedValueOnce(Response.json({ ...session, csrfToken: "again" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    fireEvent.click(button("Retry sign out"));
    await waitFor(() => expect(screen.queryByText(/may still be signed in/)).toBeNull());
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(/\/logout$/), expect.objectContaining({
      headers: { Accept: "application/json", "X-CSRF-Token": "again" },
    }));
  });

  it.each([
    ["coach", 15, "You must be at least 18 to create a coach account."],
    ["player", 9, "You must be at least 13 to create a Courtside account."],
  ] as const)("stops an underage %s before the request", async (selected, age, message) => {
    await openForm("Create account", selected);
    fill("Email", account.email);
    fill("Password", password);
    fillBirthDate(`${new Date().getUTCFullYear() - age}-01-01`);
    fireEvent.click(button("Create account"));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows friendly rate-limit copy without clearing the password", async () => {
    await openForm("Sign in");
    fill("Email", account.email);
    fill("Password", password);
    fetchMock.mockResolvedValueOnce(apiError("RATE_LIMITED", 429));
    fireEvent.click(button("Ace it"));
    expect((await screen.findByRole("alert")).textContent).toBe("Too many attempts. Wait a few minutes and try again.");
    expect(field("Password").value).toBe(password);
  });

  it.each(["Create account", "Sign in"] as const)("toggles password visibility on %s", async (action) => {
    await openForm(action);
    fill("Password", password);
    expect(field("Password").type).toBe("password");
    expect(getComputedStyle(button("Show password")).minHeight).toBe("44px");
    fireEvent.click(button("Show password"));
    expect(field("Password").type).toBe("text");
    expect(field("Password").value).toBe(password);
    fireEvent.click(button("Hide password"));
    expect(field("Password").type).toBe("password");
  });

  it("omits the optional name and preserves the signup fields when changing role", async () => {
    await openForm("Create account");
    fill("Email", account.email);
    fill("Password", password);
    fillBirthDate(dateOfBirth);
    fireEvent.click(button("Switch to coach"));
    fetchMock.mockResolvedValueOnce(Response.json({ ...account, name: null }, { status: 201 }));
    pressEnter("Year");
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/signup$/), expect.objectContaining({
      body: JSON.stringify({ email: account.email, password, role: "coach", dateOfBirth }),
    }));
    expect(await screen.findByRole("heading", { name: "Coach Setup" })).toBeTruthy();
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

describe("authenticated mobile shell and profile", () => {
  it("offers coaches their classes and earnings tabs, not AI Coach", async () => {
    restoreAccount({ roles: ["coach"] });
    fetchMock.mockResolvedValueOnce(Response.json(coachProfile));
    render(<App />);
    await screen.findByRole("tablist", { name: "Main navigation" });
    expect(within(screen.getByRole("tablist", { name: "Main navigation" })).getAllByRole("tab").map((item) => item.textContent))
      .toEqual(["Book", "Schedule", "Earnings", "Profile"]);
  });

  it("keeps five tabs for an account that is both player and coach, with the rest under More", async () => {
    restoreAccount({ roles: ["player", "coach"] });
    fetchMock.mockResolvedValueOnce(Response.json(playerProfile));
    render(<App />);
    await screen.findByRole("tablist", { name: "Main navigation" });
    expect(within(screen.getByRole("tablist", { name: "Main navigation" })).getAllByRole("tab").map((item) => item.textContent))
      .toEqual(["Home", "Book", "Play", "Courts", "More"]);
    fireEvent.click(tab("More"));
    for (const name of ["Schedule", "Earnings", "Challenges", "AI Coach", "Profile"]) expect(button(name)).toBeTruthy();
  });

  it("keeps focus in the tablist during arrow-key navigation and focuses the heading on activation", async () => {
    restoreAccount();
    fetchMock.mockResolvedValueOnce(Response.json(playerProfile));
    fetchMock.mockImplementation(async (input) => new URL(String(input)).pathname.endsWith("/play")
      ? Response.json({ leagues: "/api/v1/leagues", matches: "/api/v1/matches", gauntletRuns: "/api/v1/gauntlet/runs" })
      : Response.json({ items: [], nextCursor: null }));
    render(<App />);
    await screen.findByRole("tablist", { name: "Main navigation" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Home" })));
    const skip = screen.getByRole("link", { name: "Skip to content" });
    expect(getComputedStyle(skip).position).toBe("absolute");
    expect(getComputedStyle(skip).opacity).toBe("0");
    act(() => skip.focus());
    expect(getComputedStyle(skip).opacity).toBe("1");
    fireEvent.keyDown(skip, { key: "Enter" });
    expect(document.activeElement).toBe(screen.getByRole("main"));
    expect(getComputedStyle(skip).opacity).toBe("0");
    fireEvent.click(tab("Book"));
    tab("Book").focus();
    fireEvent.keyDown(tab("Book"), { key: "ArrowRight" });
    await screen.findByText("No matches yet.");
    expect(document.activeElement).toBe(tab("Play"));
    fireEvent.keyDown(tab("Play"), { key: "ArrowRight" });
    await screen.findByRole("heading", { name: "Public Courts" });
    await act(async () => {});
    expect(document.activeElement).toBe(tab("Courts"));

    fireEvent.keyDown(tab("Courts"), { key: "ArrowLeft" });
    await act(async () => {});
    expect(document.activeElement).toBe(tab("Play"));

    openSection("AI Coach");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Analyze a clip" })));
  });

  it("updates the mounted player card after a confirmed result and when rating history reads a newer rating", async () => {
    restoreAccount();
    let confirmed = false;
    const time = "2025-01-01T12:00:00Z";
    const sets = [{ playerAGames: 6, playerBGames: 4 }];
    const match = { id: "m1", source: "league",
      playerA: { userId: account.id, displayName: "Court Player" }, playerB: { userId: "p2", displayName: "Opponent" },
      status: "awaiting_confirmation", scheduledStartsAt: time, scheduledEndsAt: time, scheduleProposal: null,
      scoreReports: [{ reportedByUserId: "p2", reportedAt: time, sets }], result: null };
    fetchMock.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/rating-history")) return Response.json({ items: [], nextCursor: null, courtsideRating: 1540, ratingConfidence: "established" });
      if (path.endsWith("/profiles/player/me")) return Response.json(confirmed
        ? { ...playerProfile, courtsideRating: 1520, ratingConfidence: "established" } : playerProfile);
      if (path.endsWith("/me/entitlements")) return Response.json(entitlements);
      if (path.endsWith("/play")) return Response.json({ leagues: "/api/v1/leagues", matches: "/api/v1/matches", gauntletRuns: "/api/v1/gauntlet/runs" });
      if (path.endsWith("/matches")) return Response.json({ items: [match], nextCursor: null });
      if (path.endsWith("/score-reports")) {
        confirmed = true;
        return Response.json({ ...match, status: "confirmed", result: { winnerUserId: account.id, sets, resolution: "dual_confirmation", resolvedAt: time } });
      }
      return Response.json(match);
    });
    render(<App />);
    await screen.findByRole("tab", { name: "More" });
    openSection("Profile");
    await screen.findByText("1500");
    expect(screen.getByText("Provisional until five rated matches")).toBeTruthy();
    fireEvent.click(tab("Play"));
    fireEvent.click(await screen.findByRole("button", { name: "View match with Opponent" }));
    fireEvent.click(await screen.findByRole("button", { name: "Match result" }));
    fireEvent.change(screen.getByLabelText(/Set 1: Court Player/), { target: { value: "6" } });
    fireEvent.change(screen.getByLabelText(/Set 1: Opponent/), { target: { value: "4" } });
    fireEvent.click(button("Review score"));
    fireEvent.click(button("Submit score"));
    await waitFor(() => expect(confirmed).toBe(true));
    openSection("Profile");
    await screen.findByText("1520");
    expect(screen.getByText("Established")).toBeTruthy();
    fireEvent.click(button("View rating history"));
    await screen.findByText("1540");
    fireEvent.click(button("Back to Profile"));
    expect(screen.getByText("1540")).toBeTruthy();
    expect(screen.getByText("Established")).toBeTruthy();
  });

  it("starts on Home and lazily opens Challenges and its sections", async () => {
    restoreAccount();
    fetchMock.mockResolvedValueOnce(Response.json(playerProfile));
    render(<App />);
    await screen.findByRole("tablist", { name: "Main navigation" });
    expect(within(screen.getByRole("tablist", { name: "Main navigation" })).getAllByRole("tab").map((item) => item.textContent))
      .toEqual(["Home", "Book", "Play", "Courts", "More"]);
    expect(tab("Home").getAttribute("aria-selected")).toBe("true");
    expect(getComputedStyle(tab("Home")).minHeight).toBe("56px");
    expect(getComputedStyle(tab("Home")).minWidth).toBe("44px");

    expect(screen.queryByRole("tab", { name: "Earnings" })).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/v1/feed"))).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/v1/play"))).toBe(false);
    fetchMock.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/play")) return Response.json({ leagues: "/api/v1/leagues", matches: "/api/v1/matches", gauntletRuns: "/api/v1/gauntlet/runs" });
      return Response.json({ items: [], nextCursor: null });
    });
    openSection("Challenges");
    expect(await screen.findByText("No active challenges.")).toBeTruthy();
    fireEvent.click(tab("Activity"));
    expect(await screen.findByText("No posts yet.")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/v1/play"))).toBe(false);
    fireEvent.click(tab("Play"));
    await screen.findByText("No matches yet.");
    fetchMock.mockResolvedValueOnce(Response.json(entitlements));
    fireEvent.keyDown(tab("Play"), { key: "End" });
    expect(tab("More").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(button("Profile"));
    expect(screen.getByRole("heading", { name: "Profile" })).toBeTruthy();
    await screen.findByText("Masters");
    fireEvent.keyDown(tab("More"), { key: "Home" });
    expect(tab("Home").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("Home"));
    fireEvent.click(button("Night Session"));
    expect(button("Day Session")).toBeTruthy();
  });

  it("refreshes mounted Feed and Play after a successful Profile unblock, but not after a failed write", async () => {
    restoreAccount();
    let unblockStatus = 500;
    let blocked = true;
    let feedReads = 0;
    let matchReads = 0;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => fetchMock(input, init));
    fetchMock.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/profiles/player/me")) return Response.json(playerProfile);
      if (path.endsWith("/me/entitlements")) return Response.json(entitlements);
      if (path.endsWith("/play")) return Response.json({ leagues: "/api/v1/leagues", matches: "/api/v1/matches", gauntletRuns: "/api/v1/gauntlet/runs" });
      if (path.endsWith("/matches")) matchReads++;
      if (path.endsWith("/safety/blocks/b1") && init?.method === "DELETE") {
        if (unblockStatus !== 204) return apiError("INTERNAL_ERROR", unblockStatus);
        blocked = false;
        return new Response(null, { status: 204 });
      }
      if (path.endsWith("/safety/blocks")) return Response.json({
        items: blocked ? [{ id: "b1", displayLabel: "Opponent", createdAt: account.createdAt }] : [], nextCursor: null,
      });
      if (path.endsWith("/feed")) {
        feedReads++;
        return Response.json({ items: blocked ? [] : [{
          id: "p1", authorDisplayName: "Opponent", text: "Back on court.", visibility: "community",
          kudosCount: 0, viewerHasKudos: false, viewerIsAuthor: false, commentCount: 0, createdAt: account.createdAt,
        }], nextCursor: null });
      }
      return Response.json({ items: [], nextCursor: null });
    });
    render(<App />);
    await screen.findByRole("tab", { name: "More" });
    openSection("Challenges");
    fireEvent.click(tab("Activity"));
    await screen.findByText("No posts yet.");
    fireEvent.click(tab("Play"));
    await screen.findByText("No matches yet.");
    openSection("Profile");
    const unblock = await screen.findByRole("button", { name: "Unblock Opponent" });
    await act(async () => { fireEvent.click(unblock); });
    await screen.findByText("We couldn't remove this block. Try again.");
    expect([feedReads, matchReads]).toEqual([1, 1]);
    unblockStatus = 204;
    fireEvent.click(button("Unblock Opponent"));
    await screen.findByText("Block removed.");
    openSection("Challenges");
    fireEvent.click(tab("Activity"));
    expect(await screen.findByText("Back on court.")).toBeTruthy();
    await waitFor(() => expect([feedReads, matchReads]).toEqual([2, 2]));
  });

  it("treats an account with no age signal as a minor", async () => {
    restoreAccount({ roles: ["player"], isMinor: undefined });
    fetchMock.mockResolvedValueOnce(apiError("PROFILE_NOT_FOUND", 404));
    render(<App />);
    expect(await screen.findByText(/private by default and hidden from public directories/)).toBeTruthy();
  });

  it("validates and saves the minor player's setup and seeds the selected band without exposing the profile", async () => {
    restoreAccount({ roles: ["player"], isMinor: true, name: null });
    fetchMock.mockResolvedValueOnce(apiError("PROFILE_NOT_FOUND", 404));
    render(<App />);
    const save = await screen.findByRole("button", { name: "Continue to app" });
    expect(screen.getByText(/private by default and hidden from public directories/)).toBeTruthy();
    fireEvent.click(save);
    expect(screen.getByText("Enter a display name.")).toBeTruthy();
    fillProfile("Display name, required", playerProfile.displayName!);
    fillProfile("Home ZIP", "1");
    fillProfile("Self-reported UTR", "17");
    fillProfile("Self-reported NTRP", "0.9");
    fireEvent.click(save);
    expect(screen.getByText("Enter a 5-digit ZIP code.")).toBeTruthy();
    expect(screen.getByText("Enter a UTR from 1.0 to 16.5.")).toBeTruthy();
    expect(screen.getByText("Enter an NTRP from 1.0 to 7.0.")).toBeTruthy();
    fillProfile("Home ZIP", "02139");
    fillProfile("Home city", "Cambridge");
    fillProfile("Self-reported UTR", "5.25");
    fillProfile("Self-reported NTRP", "1.0");
    fireEvent.click(role(/^Right$/));
    expect(role(/^Right$/).getAttribute("aria-checked")).toBe("true");
    expect(role(/^Left$/).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(role(/^3\.5$/));
    fetchMock.mockResolvedValueOnce(apiError("UNAVAILABLE", 503));
    await act(async () => { fireEvent.click(save); });
    expect(await screen.findByText("We couldn't save. Try again.")).toBeTruthy();
    fetchMock.mockResolvedValueOnce(Response.json(playerProfile, { status: 201 }));
    fireEvent.click(save);
    expect(await screen.findByRole("tab", { name: "Book" })).toBeTruthy();
    const last = fetchMock.mock.calls.at(-1);
    expect(last?.[0]).toMatch(/\/profiles\/player\/me$/);
    expect(last?.[1]?.method).toBe("PUT");
    const payload = JSON.parse(String(last?.[1]?.body));
    expect(payload).toMatchObject({ homeZip: "02139", homeCity: "Cambridge", homeRadiusMiles: 15, selfReportedUtr: 5.25,
      selfReportedNtrp: 1, dominantHand: "right", provisionalSkillBand: "3.5" });
    expect(payload).not.toHaveProperty("isPublic");
    fetchMock.mockResolvedValueOnce(Response.json(entitlements));
    openSection("Profile");
    expect(screen.getByText(/private by default and hidden from public directories/)).toBeTruthy();
    await screen.findByText("Masters");
  });

  it("creates a private coach profile using the server's editable fields", async () => {
    restoreAccount({ roles: ["coach"], isMinor: false });
    fetchMock.mockResolvedValueOnce(apiError("PROFILE_NOT_FOUND", 404));
    render(<App />);
    const save = await screen.findByRole("button", { name: "Continue to app" });
    fillProfile("Display name, required", "Court Coach");
    fillProfile("Home city", "Cambridge");
    fillProfile("Bio", "Club coach");
    fillProfile("Hourly rate (USD)", "60");
    fillProfile("Certifications (comma separated)", " PTR, USPTA ");
    fillProfile("Playing background", "College tennis");
    fetchMock.mockResolvedValueOnce(Response.json(coachProfile, { status: 201 }));
    fireEvent.click(save);
    await screen.findByRole("tab", { name: "Book" });
    const last = fetchMock.mock.calls.at(-1);
    expect(last?.[0]).toMatch(/\/profiles\/coach\/me$/);
    expect(JSON.parse(String(last?.[1]?.body))).toMatchObject({ displayName: "Court Coach", homeCity: "Cambridge",
      bio: "Club coach", hourlyRateCents: 6000, certifications: ["PTR", "USPTA"], playingBackground: "College tennis", isPublic: false });
    fetchMock.mockResolvedValueOnce(Response.json(entitlements));
    fireEvent.click(tab("Profile"));
    expect(screen.getByRole("heading", { name: "Coach card" })).toBeTruthy();
    expect(screen.getByText("$60.00/hr")).toBeTruthy();
    await screen.findByRole("heading", { name: "Membership and billing" });
  });

  it("can skip setup, and shows an empty player card rather than creating a profile", async () => {
    restoreAccount();
    fetchMock.mockResolvedValueOnce(apiError("PROFILE_NOT_FOUND", 404));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Skip for now" }));
    expect(tab("Book")).toBeTruthy();
    fetchMock.mockResolvedValueOnce(Response.json({ playerMembership: null, coachMembership: null, grantedEntitlements: [] }));
    openSection("Profile");
    expect(screen.getByRole("heading", { name: "Player card" })).toBeTruthy();
    expect(screen.getAllByText("Not set").length).toBeGreaterThan(1);
    expect(await screen.findByRole("heading", { name: "Membership and billing" })).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === "PUT")).toBe(false);
    fireEvent.click(button("Edit player card"));
    expect(screen.getByText("Your skill band")).toBeTruthy();
    fireEvent.click(role(/^4\.0$/));
    fetchMock.mockResolvedValueOnce(Response.json(playerProfile, { status: 201 }));
    fireEvent.click(button("Save"));
    expect(await screen.findByText("Profile saved.")).toBeTruthy();
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toHaveProperty("provisionalSkillBand", "4.0");
  });

  it("preserves coach certification names containing commas during an unrelated edit", async () => {
    const certifications = ["USTA, Level 2", "PTR"];
    restoreAccount({ roles: ["coach"] });
    fetchMock.mockResolvedValueOnce(Response.json({ ...coachProfile, certifications }));
    render(<App />);
    fetchMock.mockResolvedValueOnce(Response.json(entitlements));
    fireEvent.click(await screen.findByRole("tab", { name: "Profile" }));
    fireEvent.click(button("Edit coach card"));
    fillProfile("Bio", "Updated coach bio");
    fetchMock.mockResolvedValueOnce(Response.json({ ...coachProfile, certifications, bio: "Updated coach bio" }));
    fireEvent.click(button("Save"));
    expect(await screen.findByText("Profile saved.")).toBeTruthy();
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ bio: "Updated coach bio", certifications });
  });

  it("shows the server-backed coach entitlement without a plan comparison", async () => {
    restoreAccount({ roles: ["coach"] });
    fetchMock.mockResolvedValueOnce(Response.json(coachProfile));
    render(<App />);
    fetchMock.mockResolvedValueOnce(Response.json({ ...entitlements, coachMembership: {
      tier: "tour_pro_coach", billing: { provider: null, trialEndsAt: null },
    } }));
    fireEvent.click(await screen.findByRole("tab", { name: "Profile" }));
    expect(await screen.findByText("Tour Pro Coach")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "See plans" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Starter Coach" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Masters" })).toBeNull();
  });

  it("keeps Feed and its requests out of coach-only accounts", async () => {
    restoreAccount({ roles: ["coach"] });
    fetchMock.mockResolvedValueOnce(Response.json(coachProfile)).mockResolvedValueOnce(Response.json(entitlements));
    render(<App />);
    const navigation = await screen.findByRole("tablist", { name: "Main navigation" });
    expect(within(navigation).getAllByRole("tab").map((item) => item.textContent)).toEqual(["Book", "Schedule", "Earnings", "Profile"]);
    fireEvent.keyDown(tab("Book"), { key: "End" });
    expect(tab("Profile").getAttribute("aria-selected")).toBe("true");
    await screen.findByRole("heading", { name: "Coach card" });
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/v1/feed"))).toBe(false);
  });

  it("does not let a late save from the signed-out account bypass the next account's setup", async () => {
    restoreAccount();
    fetchMock.mockResolvedValueOnce(Response.json(playerProfile));
    render(<App />);
    fetchMock.mockResolvedValueOnce(Response.json(entitlements));
    await screen.findByRole("tab", { name: "More" });
    openSection("Profile");
    fireEvent.click(button("Edit player card"));
    fillProfile("Display name, required", "Previous account edit");
    const oldSave = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(oldSave.promise);
    fireEvent.click(button("Save"));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fireEvent.click(button("Sign out"));
    fireEvent.click(await screen.findByRole("button", { name: "Get on court" }));
    const nextAccount: typeof account = { ...account, id: "efd8c4f3-abf9-42f4-9e8f-fb3d76cb42aa", email: "new-player@example.com", roles: ["player"] };
    fill("Email", nextAccount.email);
    fill("Password", password);
    mockWebSignIn({ ...session, account: nextAccount });
    fetchMock.mockResolvedValueOnce(apiError("PROFILE_NOT_FOUND", 404));
    fireEvent.click(button("Ace it"));
    expect(await screen.findByRole("button", { name: "Continue to app" })).toBeTruthy();
    await act(async () => { oldSave.resolve(Response.json({ ...playerProfile, displayName: "Previous account edit" })); });
    expect(button("Continue to app")).toBeTruthy();
    expect(screen.queryByText("Previous account edit")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Book" })).toBeNull();
  });

  it("retries a failed profile lookup and can continue without blocking other sections", async () => {
    restoreAccount();
    fetchMock.mockResolvedValueOnce(apiError("UNAVAILABLE", 503));
    render(<App />);
    const retry = await screen.findByRole("button", { name: "Retry profile setup" });
    fetchMock.mockResolvedValueOnce(apiError("UNAVAILABLE", 503));
    fireEvent.click(retry);
    fireEvent.click(await screen.findByRole("button", { name: "Skip for now" }));
    fetchMock.mockResolvedValueOnce(apiError("UNAVAILABLE", 503));
    fetchMock.mockResolvedValueOnce(Response.json(entitlements));
    openSection("Profile");
    expect(await screen.findByRole("button", { name: "Retry profile card" })).toBeTruthy();
    expect(screen.getByText("Masters")).toBeTruthy();
    expect(screen.getByText(account.email)).toBeTruthy();
    fetchMock.mockResolvedValueOnce(Response.json(playerProfile));
    fireEvent.click(button("Retry profile card"));
    expect(await screen.findByText("Court Player")).toBeTruthy();
  });

  it("shows profile details, edits with a dirty discard confirmation, retries membership and signs out", async () => {
    restoreAccount();
    fetchMock.mockResolvedValueOnce(Response.json(playerProfile));
    render(<App />);
    fetchMock.mockResolvedValueOnce(apiError("UNAVAILABLE", 503));
    await screen.findByRole("tab", { name: "More" });
    openSection("Profile");
    for (const name of ["Player card", "Membership and billing", "Account"]) {
      expect(screen.getByRole("heading", { name })).toBeTruthy();
    }
    expect(screen.getByText("Court Player")).toBeTruthy();
    expect(screen.getByText("Provisional until five rated matches")).toBeTruthy();
    expect(screen.getByText("1500")).toBeTruthy();
    expect(screen.getByText("02139")).toBeTruthy();
    expect(await screen.findByText("We couldn't load this section. Try again.")).toBeTruthy();
    fetchMock.mockResolvedValueOnce(Response.json(entitlements));
    fireEvent.click(button("Retry membership"));
    expect(await screen.findByText("Masters")).toBeTruthy();
    expect(screen.queryByText("No saved cards.")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Virtual tennis bag" })).toBeNull();
    expect(screen.queryByRole("button", { name: "See plans" })).toBeNull();

    fireEvent.click(button("Edit player card"));
    expect(screen.queryByText("Your skill band")).toBeNull();
    fillProfile("Display name, required", "Updated Player");
    fireEvent.click(button("Cancel"));
    expect(screen.getByText("Discard changes?")).toBeTruthy();
    fireEvent.click(button("Keep editing"));
    expect(profileField("Display name, required").value).toBe("Updated Player");
    fireEvent.click(button("Cancel"));
    fireEvent.click(button("Discard changes"));
    expect(screen.getByText("Court Player")).toBeTruthy();
    fireEvent.click(button("Edit player card"));
    fillProfile("Display name, required", "Updated Player");
    fetchMock.mockResolvedValueOnce(Response.json({ ...playerProfile, displayName: "Updated Player" }));
    fireEvent.click(button("Save"));
    expect(await screen.findByText("Profile saved.")).toBeTruthy();
    expect(screen.getByText("Updated Player")).toBeTruthy();

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fireEvent.click(button("Sign out"));
    expect(await screen.findByRole("button", { name: "Create account" })).toBeTruthy();
    expect(clearAccessToken).toHaveBeenCalledOnce();
  });

  it("adds, edits and removes account-local rackets", async () => {
    render(<TennisBag accountId={account.id} />);
    expect(await screen.findByText("No rackets yet. Add one to track your strings.")).toBeTruthy();
    fireEvent.click(button("Add racket"));
    fireEvent.click(button("Save racket"));
    expect(screen.getByText("Enter a racket name.")).toBeTruthy();
    fillProfile("Racket, required", "Blade");
    fillProfile("String", "Poly");
    fillProfile("Tension", "23");
    fireEvent.click(role(/^kg$/));
    fireEvent.click(button("Save racket"));
    expect(await screen.findByText("Racket saved.")).toBeTruthy();
    expect(screen.getByText("Tension: 23 kg")).toBeTruthy();
    fireEvent.click(button("Edit Blade"));
    fillProfile("Racket, required", "Blade 98");
    fireEvent.click(button("Save racket"));
    expect(await screen.findByRole("button", { name: "Remove Blade 98" })).toBeTruthy();
    fireEvent.click(button("Remove Blade 98"));
    expect(screen.getByText("Remove Blade 98?")).toBeTruthy();
    fireEvent.click(button("Keep racket"));
    expect(screen.queryByText("Remove Blade 98?")).toBeNull();
    fireEvent.click(button("Remove Blade 98"));
    fireEvent.click(button("Confirm removal"));
    expect(await screen.findByText("Racket removed.")).toBeTruthy();
    expect(screen.getByText("No rackets yet. Add one to track your strings.")).toBeTruthy();
  });

  it("reports a device bag save failure without changing the bag", async () => {
    render(<TennisBag accountId={account.id} />);
    await screen.findByText("No rackets yet. Add one to track your strings.");
    fireEvent.click(button("Add racket"));
    fillProfile("Racket, required", "Blade");
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("Storage unavailable"); });
    await act(async () => { fireEvent.click(button("Save racket")); });
    expect(await screen.findByText("We couldn't save. Try again.")).toBeTruthy();
    fireEvent.click(button("Cancel racket edit"));
    expect(screen.getByText("No rackets yet. Add one to track your strings.")).toBeTruthy();
    vi.restoreAllMocks();
  });
});
