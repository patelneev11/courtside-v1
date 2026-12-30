import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthForm } from "@/components/AuthForm";
import GoogleLinkPage from "@/app/(app)/settings/account/page";
import SignInPage from "@/app/sign-in/page";
import SignUpPage from "@/app/sign-up/page";
import { SignedInHome } from "@/components/SignedInHome";
import { Providers } from "@/app/providers";
import { AppShell } from "@/components/AppShell";
import * as auth from "@/lib/auth";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
const route = vi.hoisted(() => ({ pathname: "/sign-in" }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => route.pathname }));

const json = (body: unknown, status = 200) => Response.json(body, { status });
const csrf = () => json({ csrfToken: "token" });
const loggedIn = () => json({ transport: "cookie", session: {} });
const failure = (code: string, status: number) => json({ error: { code, message: "", details: {}, requestId: "r" } }, status);

function mockFetch(...responses: Array<Response | Promise<Response> | Error>) {
  const mock = vi.fn<typeof fetch>();
  for (const response of responses) {
    if (response instanceof Error) mock.mockRejectedValueOnce(response);
    else mock.mockImplementationOnce(async () => response);
  }
  vi.stubGlobal("fetch", mock);
  return mock;
}

const input = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;
const button = () => screen.getByRole("button", { name: /^(Ace it|Create account|Signing in…|Creating account…|Try again)$/ }) as HTMLButtonElement;
// The form-level region is first; field errors come after it.
const errorRegion = () => screen.getAllByRole("alert")[0];
const alert = () => waitFor(() => {
  expect(errorRegion().textContent).not.toBe("");
  return errorRegion().textContent;
});

async function fill(mode: "sign-up" | "sign-in", values: { email?: string; password?: string; role?: string } = {}) {
  const user = userEvent.setup();
  const { email = "player@example.test", password = "correct horse battery", role = "player" } = values;
  if (mode === "sign-up") {
    await user.type(input(/^name/i), "Sam Player");
    await user.type(input(/date of birth/i), "2000-01-31");
    await user.click(screen.getByRole("radio", { name: new RegExp(role) }));
  }
  await user.type(input(/^email/i), email);
  await user.type(input(/^password/i), password);
  return user;
}

async function submit(mode: "sign-up" | "sign-in", values?: Parameters<typeof fill>[1]) {
  const user = await fill(mode, values);
  await user.click(button());
  return user;
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  router.replace.mockClear();
});

it("shows and hides the password and resets visibility on blur", async () => {
  const user = userEvent.setup();
  render(<AuthForm mode="sign-in" />);
  await user.click(input(/^password/i));
  expect(screen.getAllByLabelText(/password/i)).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Show typed characters" }));
  expect(input(/^password/i).type).toBe("text");
  await user.click(screen.getByRole("button", { name: "Hide typed characters" }));
  expect(input(/^password/i).type).toBe("password");
  await user.click(input(/^email/i));
  await user.click(input(/^password/i));
  await user.click(screen.getByRole("button", { name: "Show typed characters" }));
  await user.click(input(/^email/i));
  await user.click(input(/^password/i));
  expect(input(/^password/i).type).toBe("password");
  await user.tab();
  await user.keyboard("{Enter}");
  expect(input(/^password/i).type).toBe("text");
  await user.tab({ shift: true });
  expect(input(/^password/i).type).toBe("password");
  const google = screen.getByRole<HTMLButtonElement>("button", { name: "Continue with Google" });
  expect(google.disabled).toBe(false);
  expect(button().compareDocumentPosition(google) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("keeps the password visible while typing after Show", async () => {
  const user = userEvent.setup();
  render(<AuthForm mode="sign-in" />);
  await user.click(input(/^password/i));
  await user.click(screen.getByRole("button", { name: "Show typed characters" }));
  await user.type(input(/^password/i), "x");
  expect(input(/^password/i).type).toBe("text");
  await user.click(input(/^email/i));
  expect(input(/^password/i).type).toBe("password");
});

it("offers Google sign-in in production", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const start = vi.spyOn(auth, "startGoogleSignIn").mockImplementation(() => {});
  render(await SignInPage({ searchParams: Promise.resolve({}) }));
  const google = screen.getByRole<HTMLButtonElement>("button", { name: "Continue with Google" });
  expect(google.disabled).toBe(false);
  await userEvent.click(google);
  expect(start).toHaveBeenCalledWith(undefined);
  expect(screen.queryByText("Google sign-in is coming soon.")).toBeNull();
  expect(button().disabled).toBe(false);
});

it("offers Google sign-up and passes through the requested destination", async () => {
  const start = vi.spyOn(auth, "startGoogleSignIn").mockImplementation(() => {});
  render(await SignUpPage({ searchParams: Promise.resolve({ next: "/book?tab=coaches", returnTo: "/home" }) }));
  await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  expect(start).toHaveBeenCalledWith("/book?tab=coaches");
});

it.each([["/analytics/history", "/analytics/history"], ["/analytics%2Fhistory", "/home"]])(
  "uses only an allowed next destination after password sign-in (%s)", async (next, destination) => {
    mockFetch(csrf(), loggedIn());
    render(await SignInPage({ searchParams: Promise.resolve({ next }) }));
    await submit("sign-in");
    expect(router.replace).toHaveBeenCalledWith(destination);
  },
);

it("opens account settings after password sign-in, where linking requires an explicit action", async () => {
  const link = vi.spyOn(auth, "startGoogleLink").mockResolvedValue(undefined);
  mockFetch(csrf(), failure("INVALID_CREDENTIALS", 401), csrf(), loggedIn());
  render(await SignInPage({ searchParams: Promise.resolve({ next: "/profile", error: "ACCOUNT_LINK_REQUIRED" }) }));
  const user = await fill("sign-in");
  const linkButton = () => screen.getByRole("button", { name: "Sign in to link Google" });
  await user.click(linkButton());
  await screen.findByText("Email or password is incorrect.");
  expect(router.replace).not.toHaveBeenCalled();
  await user.type(input(/^password/i), "correct horse battery");
  await user.click(linkButton());
  expect(router.replace).toHaveBeenCalledWith("/settings/account?next=%2Fprofile");
  expect(link).not.toHaveBeenCalled();

  mockFetch(json({ id: "player", roles: ["player"] }));
  const settings = await GoogleLinkPage({ searchParams: Promise.resolve({ next: "/profile", error: "GOOGLE_ALREADY_LINKED" }) });
  render(<AppShell>{settings}</AppShell>);
  expect(await screen.findByText("This Google account is already linked to another Courtside account.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Link Google" }));
  expect(link).toHaveBeenCalledExactlyOnceWith("/profile");
});

it.each([
  ["ACCOUNT_LINK_REQUIRED", /sign in with your email and password/i],
  ["OAUTH_CANCELLED", /google sign-in was cancelled/i],
  ["OAUTH_STATE_INVALID", /session expired/i],
  ["unrecognized", /google sign-in couldn’t be completed/i],
])("announces the Google sign-in error %s", async (error, message) => {
  render(await SignInPage({ searchParams: Promise.resolve({ error }) }));
  expect(errorRegion().textContent).toMatch(message);
});

it("plays muted, inline, looping footage with a text-free panel and a separate pause control", async () => {
  const user = userEvent.setup();
  const { container } = render(<AuthForm mode="sign-in" />);
  const panel = container.querySelector("[data-rally-panel]")!;
  expect(panel.textContent).toBe("");
  expect(panel.querySelector("svg")).toBeNull();
  expect(panel.querySelector("video")).toMatchObject({ muted: true, autoplay: true, loop: true, playsInline: true });
  await user.click(screen.getByRole("button", { name: "Pause rally video" }));
  expect(panel.querySelector("video")).toBeNull();
  expect(panel.querySelector("img")?.getAttribute("src")).toBe("/videos/tennis-rally.webp");
  await user.click(screen.getByRole("button", { name: "Play rally video" }));
  fireEvent.error(panel.querySelector("video")!);
  expect(panel.querySelector("video")).toBeNull();
  expect(panel.querySelector("img")).toBeTruthy();
});

it("does not load a video when reduced motion is requested", () => {
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("prefers-reduced-motion"), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
  const { container } = render(<AuthForm mode="sign-in" />);
  const panel = container.querySelector("[data-rally-panel]")!;
  expect(panel.querySelector("video")).toBeNull();
  expect(panel.querySelector("img")?.getAttribute("src")).toBe("/videos/tennis-rally.webp");
  expect(screen.queryByRole("button", { name: "Pause rally video" })).toBeNull();
});

describe.each([
  ["sign-up", "Creating account", "Sign in", "/sign-in"],
  ["sign-in", "Signing in", "Create account", "/sign-up"],
] as const)("%s", (mode, busy, linkLabel, href) => {
  it("starts empty with a persistent status region", () => {
    render(<AuthForm mode={mode} />);
    expect(input(/^email/i).value).toBe("");
    expect(input(/^password/i).value).toBe("");
    expect(errorRegion().textContent).toBe("");
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.getByRole("link", { name: linkLabel }).getAttribute("href")).toBe(href);
  });

  it("server-renders the form, disabled until hydration", () => {
    const html = renderToString(<AuthForm mode={mode} />);
    expect(html).toContain("<h1");
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  it("shows the busy label and announces it", async () => {
    mockFetch(new Promise<Response>(() => {}));
    render(<AuthForm mode={mode} />);
    const region = screen.getByRole("status");
    await submit(mode);
    expect(button().textContent).toBe(`${busy}…`);
    expect(button().disabled).toBe(true);
    expect(input(/^email/i).disabled).toBe(true);
    expect(screen.getByRole("status")).toBe(region);
    expect(region.textContent).toBe(busy);
  });

  it("shows offline copy, keeps the input and offers a retry", async () => {
    mockFetch(new TypeError("Failed to fetch"));
    render(<AuthForm mode={mode} />);
    await submit(mode);
    expect(await alert()).toBe("You’re offline. Check your connection and try again.");
    expect(input(/^email/i).value).toBe("player@example.test");
    expect(button().textContent).toBe("Try again");
    expect(button().disabled).toBe(false);
  });

  it("writes errors into an alert region that is already mounted", async () => {
    mockFetch(new TypeError("Failed to fetch"));
    render(<AuthForm mode={mode} />);
    const region = errorRegion();
    await submit(mode);
    expect(await alert()).toBe("You’re offline. Check your connection and try again.");
    expect(errorRegion()).toBe(region);
  });

  it.each(["{Enter}", "click"])("returns focus after going offline (%s)", async (how) => {
    let reject!: (error: Error) => void;
    mockFetch(new Promise<Response>((_, fail) => (reject = fail)));
    render(<AuthForm mode={mode} />);
    const user = await fill(mode);
    const control = how === "click" ? button() : input(/^password/i);
    if (how === "click") await user.click(control);
    else await user.keyboard(how);
    // jsdom keeps focus on a disabled control; browsers move it to the body.
    document.body.tabIndex = -1;
    document.body.focus();
    reject(new TypeError("Failed to fetch"));
    try {
      await alert();
      await waitFor(() => expect(document.activeElement).toBe(control));
    } finally {
      document.body.removeAttribute("tabindex");
    }
  });

  it("re-validates an invalid email as it is edited", async () => {
    const fetchMock = mockFetch();
    render(<AuthForm mode={mode} />);
    const user = await submit(mode, { email: "name@example" });
    expect(screen.getByText("Enter an email address, like name@example.com.")).toBeTruthy();
    expect(document.activeElement).toBe(input(/^email/i));
    await user.type(input(/^email/i), ".com");
    expect(screen.queryByText("Enter an email address, like name@example.com.")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("sign-in", () => {
  it("validates empty fields", async () => {
    render(<AuthForm mode="sign-in" />);
    await userEvent.click(button());
    expect(screen.getByText("Enter your email.")).toBeTruthy();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
    expect(document.activeElement).toBe(input(/^email/i));
  });

  it("rejects a password over 128 characters without sending it", async () => {
    const fetchMock = mockFetch();
    render(<AuthForm mode="sign-in" />);
    await userEvent.type(input(/^email/i), "player@example.test");
    fireEvent.change(input(/^password/i), { target: { value: "a".repeat(129) } });
    await userEvent.click(button());
    expect(screen.getByText("Use no more than 128 characters.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("drops the rejected-password marks on edit but keeps a later field error", async () => {
    mockFetch(csrf(), failure("INVALID_CREDENTIALS", 401));
    render(<AuthForm mode="sign-in" />);
    const user = await submit("sign-in");
    await alert();
    await user.type(input(/^password/i), "x");
    expect(input(/^password/i).hasAttribute("aria-invalid")).toBe(false);
    expect(input(/^password/i).hasAttribute("aria-describedby")).toBe(false);
    await user.clear(input(/^password/i));
    await user.click(button());
    expect(input(/^password/i).getAttribute("aria-invalid")).toBe("true");
    const description = input(/^password/i).getAttribute("aria-describedby")!;
    expect(document.getElementById(description)?.textContent).toBe("Enter your password.");
  });

  it("sets autocomplete hints", () => {
    render(<AuthForm mode="sign-in" />);
    expect(input(/^email/i).getAttribute("autocomplete")).toBe("username");
    expect(input(/^password/i).getAttribute("autocomplete")).toBe("current-password");
  });

  it("routes to the signed-in screen on success", async () => {
    mockFetch(csrf(), loggedIn());
    render(<AuthForm mode="sign-in" />);
    await submit("sign-in");
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/home"));
  });

  it("clears and focuses the password on bad credentials", async () => {
    mockFetch(csrf(), failure("INVALID_CREDENTIALS", 401));
    render(<AuthForm mode="sign-in" />);
    await submit("sign-in");
    expect(await alert()).toBe("Email or password is incorrect.");
    expect(input(/^email/i).value).toBe("player@example.test");
    expect(input(/^password/i).value).toBe("");
    expect(document.activeElement).toBe(input(/^password/i));
    expect(input(/^password/i).getAttribute("aria-invalid")).toBe("true");
    const description = input(/^password/i).getAttribute("aria-describedby")!;
    expect(document.getElementById(description)?.textContent).toBe("Email or password is incorrect.");
    expect(screen.queryByText("Enter your password.")).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each([
    [failure("CSRF_INVALID", 403), "Something went wrong. Try again."],
    [new Response("Too Many Requests", { status: 429 }), "Too many attempts. Wait a few minutes and try again."],
    [new Response("Internal Server Error", { status: 500 }), "Something went wrong. Try again."],
  ])("shows an error for a failed login %#", async (response, message) => {
    mockFetch(csrf(), response);
    render(<AuthForm mode="sign-in" />);
    await submit("sign-in");
    expect(await alert()).toBe(message);
  });
});

describe("sign-up", () => {
  it.each([[11, false], [12, true], [128, true], [129, false]])(
    "validates a password of %d emoji by code point",
    async (length, valid) => {
      const fetchMock = mockFetch(new Response(null, { status: 201 }), csrf(), loggedIn());
      render(<AuthForm mode="sign-up" />);
      const user = await fill("sign-up");
      fireEvent.change(input(/^password/i), { target: { value: "🎾".repeat(length) } });
      await user.click(button());
      if (valid) {
        await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/home"));
        expect(fetchMock.mock.calls.filter(([url]) => url === "/api/v1/auth/signup")).toHaveLength(1);
      } else {
        expect(screen.getByText(length < 12 ? "Use at least 12 characters." : "Use no more than 128 characters.")).toBeTruthy();
        expect(fetchMock).not.toHaveBeenCalled();
      }
    },
  );

  it("validates every field and describes the password rule", async () => {
    render(<AuthForm mode="sign-up" />);
    expect(screen.getByText("Use 12 to 128 characters.")).toBeTruthy();
    expect(input(/^password/i).getAttribute("autocomplete")).toBe("new-password");
    expect(input(/date of birth/i).getAttribute("autocomplete")).toBe("bday");
    await userEvent.click(button());
    for (const message of ["Enter your name.", "Use at least 12 characters.", "Enter your date of birth.", "Choose player or coach."]) {
      expect(screen.getByText(message)).toBeTruthy();
    }
    expect(document.activeElement).toBe(input(/^name/i));
  });

  it.each([12, 65, 128])("sends a password with %i Unicode code points unchanged", async (length) => {
    const password = "🎾".repeat(length);
    const fetchMock = mockFetch(json({}, 201), csrf(), loggedIn());
    render(<AuthForm mode="sign-up" />);
    await submit("sign-up", { password });
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/home"));
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({ password });
  });

  it.each([
    [11, "Use at least 12 characters."],
    [129, "Use no more than 128 characters."],
  ])("rejects a password with %i Unicode code points without sending it", async (length, message) => {
    const fetchMock = mockFetch();
    render(<AuthForm mode="sign-up" />);
    await submit("sign-up", { password: "🎾".repeat(length) });
    expect(screen.getByText(message)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["player", "coach"])("signs up a %s, logs in and routes", async (role) => {
    const fetchMock = mockFetch(json({}, 201), csrf(), loggedIn());
    render(<AuthForm mode="sign-up" />);
    await submit("sign-up", { role });
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/home"));
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({ role, dateOfBirth: "2000-01-31" });
  });

  it("moves focus to the heading when only the account was created", async () => {
    mockFetch(json({}, 201), new TypeError("Failed to fetch"));
    render(<AuthForm mode="sign-up" />);
    await submit("sign-up");
    await waitFor(() => expect(screen.getAllByRole("status")[0].textContent).toBe("Your account was created. Sign in to continue."));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
  });

  it.each([
    ["EMAIL_IN_USE", 409, "We couldn't create an account with that email. Try signing in or use another email."],
    ["AGE_INELIGIBLE", 403, "You must be at least 13 to create an account."],
    ["ROLE_INELIGIBLE", 403, "You must be 18 or older to sign up as a coach."],
    ["VALIDATION_ERROR", 400, "Check your details and try again."],
    ["RATE_LIMITED", 429, "Too many attempts. Wait a few minutes and try again."],
  ])("explains %s", async (code, status, message) => {
    mockFetch(failure(code, status));
    render(<AuthForm mode="sign-up" />);
    await submit("sign-up");
    expect(await alert()).toBe(message);
  });
});

describe("signed-in screen", () => {
  it("confirms the session", async () => {
    const fetch = mockFetch(json({ name: "Sam", roles: ["player", "coach"] }));
    render(<SignedInHome />);
    expect(await screen.findByRole("heading", { name: /Good (morning|afternoon|evening), Sam/ })).toBeTruthy();
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/me");
    expect(screen.getAllByRole("link").filter((link) => link.closest("nav")).map((link) => link.getAttribute("href")))
      .toEqual(["/home", "/book", "/public-courts", "/challenge", "/ai-coach", "/analytics", "/feed", "/profile", "/coach"]);
  });

  it("finds the next match and booking on later pages", async () => {
    const sooner = "2099-03-01T18:00:00Z";
    const later = "2099-03-02T18:00:00Z";
    const match = (displayName: string, scheduledStartsAt: string) => ({
      source: "league", status: "scheduled", scheduledStartsAt,
      playerA: { userId: "player", displayName: "Sam" }, playerB: { userId: "opponent", displayName },
    });
    const booking = (kind: string, startsAt: string) => ({ status: "confirmed", startsAt, item: { kind }, timezone: "UTC" });
    const page = (items: object[], nextCursor: string | null = null) => json({ items, nextCursor });
    const fetch = vi.fn(async (input: string) => {
      const { pathname, searchParams } = new URL(input, "https://courtside.test");
      const cursor = searchParams.get("cursor");
      if (pathname === "/api/v1/me") return json({ id: "player", name: "Sam", roles: ["player"] });
      if (pathname.endsWith("/matches")) return cursor
        ? page([match("Sooner opponent", sooner)]) : page([match("Later opponent", later)], "matches-next");
      if (pathname.endsWith("/bookings")) return cursor
        ? page([booking("lesson", sooner)]) : page([booking("court", later)], "bookings-next");
      if (pathname.endsWith("/profiles/player/me")) return failure("PROFILE_NOT_FOUND", 404);
      return page([]);
    });
    vi.stubGlobal("fetch", fetch);
    render(<SignedInHome />);
    expect(await screen.findByRole("heading", { name: "You vs. Sooner opponent" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Coaching lesson" })).toBeTruthy();
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(expect.arrayContaining([
      "/api/v1/matches?cursor=matches-next&limit=100", "/api/v1/bookings?cursor=bookings-next&limit=100",
    ]));
  });

  it("restores heading focus after the loading heading disappears on sign-in navigation", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    let resolveAccount!: (response: Response) => void;
    mockFetch(new Promise((resolve) => { resolveAccount = resolve; }));
    const { rerender } = render(<Providers><h1>Sign in</h1></Providers>);
    route.pathname = "/home";
    rerender(<Providers><SignedInHome /></Providers>);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Courtside" }));
    resolveAccount(json({ roles: ["player"] }));
    expect(await screen.findByRole("heading", { name: "Home" })).toBe(document.activeElement);
  });

  it("sends visitors without a session to sign in", async () => {
    mockFetch(failure("UNAUTHENTICATED", 401));
    render(<SignedInHome />);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/sign-in"));
  });

  it("offers a retry when the session check fails", async () => {
    mockFetch(new TypeError("Failed to fetch"), json({ roles: ["player"] }));
    render(<SignedInHome />);
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Home" })).toBeTruthy();
  });
});

describe("route changes", () => {
  it("focuses the new heading, but not on first load", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const { rerender } = render(<Providers><h1>Sign in</h1></Providers>);
    expect(document.activeElement).toBe(document.body);
    route.pathname = "/sign-up";
    rerender(<Providers><h1>Create your account</h1></Providers>);
    expect(document.activeElement).toBe(screen.getByRole("heading"));
  });
});
