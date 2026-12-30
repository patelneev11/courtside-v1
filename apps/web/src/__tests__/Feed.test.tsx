import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { AppShell } from "@/components/AppShell";
import { Feed } from "@/components/Feed";
import { type Account, type ActivitySession, type FeedComment, type FeedPost } from "@/lib/api";

vi.mock("next/navigation", () => ({ usePathname: () => "/feed", useRouter: () => ({ replace: vi.fn() }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const createdAt = "2026-12-26T14:00:00Z";
const account: Account = {
  id: "player", email: "player@example.test", name: "Ace", image: null, emailVerified: null, roles: ["player"],
  isMinor: false, createdAt, updatedAt: createdAt,
};
const post: FeedPost = {
  id: "post-1", authorDisplayName: "Ace", text: "Great rally", visibility: "community", kudosCount: 2,
  viewerHasKudos: false, viewerIsAuthor: false, commentCount: 1, createdAt,
};
const session: ActivitySession = {
  id: "session-1", startsAt: createdAt, endsAt: "2026-12-26T15:00:00Z", distanceMeters: 950, caloriesBurned: 0, createdAt,
};
const comment: FeedComment = { id: "comment-1", authorDisplayName: "Sam", text: "Well played", createdAt };
const page = <T,>(items: T[] = [], nextCursor: string | null = null) => ({ items, nextCursor });
const fail = (code = "UNKNOWN", status = 500, headers?: HeadersInit) => Response.json({ error: { code } }, { status, headers });
const noContent = () => new Response(null, { status: 204 });
const button = (name: string) => screen.getByRole("button", { name });
const field = (name: string) => screen.getByLabelText(new RegExp(`^${name.replace(/[()]/g, "\\$&")}(?: \\*)?$`)) as HTMLInputElement;
const change = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const tab = (name: string) => screen.getByRole("tab", { name });
const submit = (name: string) => fireEvent.click(button(name));
const writeKey = (options?: RequestInit) => new Headers(options?.headers).get("Idempotency-Key");

function mount(routes: Record<string, (init?: RequestInit) => unknown> = {}, isMinor = false, roles = account.roles) {
  const defaults = { "/me": { ...account, isMinor, roles }, "/feed": page(), "/sessions": page(), "/auth/session": { csrfToken: "token" } };
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const path = input.slice("/api/v1".length);
    const route = routes[`${init?.method ?? "GET"} ${path}`] ?? routes[path];
    const payload = route ? await route(init) : defaults[path as keyof typeof defaults] ?? fail();
    return payload instanceof Response ? payload : Response.json(payload);
  });
  vi.stubGlobal("fetch", fetch);
  render(<AppShell><Feed /></AppShell>);
  return fetch;
}

it("shows a player-only notice to coach-only accounts without fetching posts or sessions", async () => {
  const fetch = mount({}, false, ["coach"]);
  expect(await screen.findByText("Feed and session logging are available for player accounts.")).toBeTruthy();
  expect(within(screen.getByRole("navigation")).queryByRole("link", { name: "Feed" })).toBeNull();
  expect(screen.getAllByRole("link", { name: "Coach Dashboard" }).map((link) => link.getAttribute("href"))).toEqual(["/coach", "/coach"]);
  expect(screen.queryByRole("button", { name: /Log a session|New post/ })).toBeNull();
  await waitFor(() => expect(fetch.mock.calls.map(([path]) => path)).toContain("/api/v1/me/entitlements"));
  expect(fetch.mock.calls.map(([path]) => path)).toEqual(["/api/v1/me", "/api/v1/me/entitlements"]);
});

it("displays Feed in the navigation and announces the loading then empty activity and sessions states", async () => {
  let resolveFeed!: (value: unknown) => void;
  let resolveSessions!: (value: unknown) => void;
  const feed = new Promise((resolve) => { resolveFeed = resolve; });
  const sessionPage = new Promise((resolve) => { resolveSessions = resolve; });
  const loadFeed = vi.fn(() => feed);
  const loadSessions = vi.fn(() => sessionPage);
  const fetch = mount({
    "GET /feed": loadFeed,
    "GET /sessions": loadSessions,
  });
  expect(await screen.findByText("Loading posts…")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Feed", current: "page" }).getAttribute("href")).toBe("/feed");
  expect(fetch).not.toHaveBeenCalledWith("/api/v1/sessions", expect.anything());
  await waitFor(() => expect(loadFeed).toHaveBeenCalledTimes(1));
  await act(async () => resolveFeed(page()));
  const activity = screen.getByRole("tabpanel", { name: "Activity feed" });
  expect(within(activity).getByRole("heading", { name: "Activity posts", level: 2 })).toBeTruthy();
  expect(within(activity).getByText("No posts yet.")).toBeTruthy();
  expect(button("New post")).toBeTruthy();
  tab("Activity feed").focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(tab("My sessions"));
  expect(await screen.findByText("Loading sessions…")).toBeTruthy();
  await waitFor(() => expect(loadSessions).toHaveBeenCalledTimes(1));
  await act(async () => resolveSessions(page()));
  const sessions = screen.getByRole("tabpanel", { name: "My sessions" });
  expect(within(sessions).getByRole("heading", { name: "Session history", level: 2 })).toBeTruthy();
  expect(within(sessions).getByText("No sessions yet.")).toBeTruthy();
  expect(within(sessions).getByRole("button", { name: "Log a session" })).toBeTruthy();
});

it("retries initial activity and sessions errors", async () => {
  const loadFeed = vi.fn().mockReturnValueOnce(fail()).mockReturnValue(page([post]));
  const loadSessions = vi.fn().mockReturnValueOnce(fail()).mockReturnValue(page([session]));
  mount({ "/feed": loadFeed, "/sessions": loadSessions });
  expect(await screen.findByText("We couldn't load posts.")).toBeTruthy();
  submit("Try again");
  expect(await screen.findByText(post.text)).toBeTruthy();
  fireEvent.click(tab("My sessions"));
  expect(await screen.findByText("We couldn't load your sessions.")).toBeTruthy();
  submit("Try again");
  expect(await screen.findByText("60 minutes")).toBeTruthy();
  expect(screen.getByText("Distance: 950 meters")).toBeTruthy();
  expect(screen.getByText("Calories burned: 0")).toBeTruthy();
});

it("retains earlier posts after a page error, announces additions, and moves focus only when Load more disappears", async () => {
  const second = { ...post, id: "post-2", text: "Second page" };
  const third = { ...post, id: "post-3", text: "Third page" };
  const loadMore = vi.fn().mockReturnValueOnce(fail()).mockReturnValue(page([second], "last"));
  mount({ "/feed": () => page([post], "a/b?"), "/feed?cursor=a%2Fb%3F": loadMore, "/feed?cursor=last": () => page([third]) });
  await screen.findByText(post.text);
  const more = button("Load more");
  await userEvent.click(more);
  expect(await screen.findByText("We couldn't load posts.")).toBeTruthy();
  expect(screen.getByText(post.text)).toBeTruthy();
  expect(document.activeElement).toBe(button("Try again"));
  await userEvent.click(button("Try again"));
  expect(await screen.findByText(second.text)).toBeTruthy();
  expect(screen.getByText("1 item added.").getAttribute("role")).toBe("status");
  expect(document.activeElement).toBe(more);
  await userEvent.click(more);
  expect(await screen.findByText(third.text)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  const card = screen.getByText(third.text).closest("li");
  expect(card?.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(card);
});

it("keeps existing sessions when the next page fails", async () => {
  const more = { ...session, id: "session-2", distanceMeters: 120 };
  const next = vi.fn().mockReturnValueOnce(fail()).mockReturnValue(page([more]));
  mount({ "/sessions": () => page([session], "next"), "/sessions?cursor=next": next });
  await screen.findByText("No posts yet.");
  fireEvent.click(tab("My sessions"));
  await screen.findByText("Distance: 950 meters");
  submit("Load more");
  expect(await screen.findByText("We couldn't load your sessions.")).toBeTruthy();
  expect(screen.getByText("Distance: 950 meters")).toBeTruthy();
  submit("Try again");
  expect(await screen.findByText("Distance: 120 meters")).toBeTruthy();
});

it.each(["private", "community"] as const)("creates a trimmed %s post at the top of the feed", async (visibility) => {
  const save = vi.fn<(_init?: RequestInit) => FeedPost>(() => ({ ...post, id: "new", text: "New rally", visibility, viewerIsAuthor: true }));
  mount({ "/feed": () => page([post]), "POST /feed": save });
  await screen.findByText(post.text);
  submit("New post");
  expect(field("Visibility").value).toBe("private");
  expect(field("Post text").getAttribute("maxlength")).toBe("2000");
  change("Post text", "   ");
  submit("Publish post");
  expect(screen.getByText("Enter text for your post.")).toBeTruthy();
  expect(document.activeElement).toBe(field("Post text"));
  expect(save).not.toHaveBeenCalled();
  change("Post text", " New rally ");
  change("Visibility", visibility);
  submit("Publish post");
  const activity = within(screen.getByRole("tabpanel", { name: "Activity feed" }));
  const card = (await activity.findByText("New rally")).closest("li")!;
  expect(JSON.parse(String(save.mock.calls[0][0]?.body))).toEqual({ text: "New rally", visibility });
  expect(screen.getByText("Post saved.")).toBeTruthy();
  expect(activity.getAllByRole("listitem")[0]).toBe(card);
  if (visibility === "private") {
    expect(within(card).getByText("Private")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: /kudos|comments/ })).toBeNull();
  } else expect(within(card).getByText("Community")).toBeTruthy();
});

it("never renders community opt-in or a comment form for minors and posts privately", async () => {
  const save = vi.fn(() => ({ ...post, id: "private", visibility: "private", text: "Private note" }));
  mount({ "/feed": () => page([post]), "/feed/posts/post-1/comments": () => page([comment]), "POST /feed": save }, true);
  expect(await screen.findByText("Your activity is private.")).toBeTruthy();
  await screen.findByText(post.text);
  expect(button("2 kudos — not given").getAttribute("aria-disabled")).toBe("true");
  submit("1 comments");
  expect(await screen.findByText(comment.text)).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull();
  submit("New post");
  expect(screen.queryByRole("option", { name: /Community/ })).toBeNull();
  change("Post text", "Private note");
  submit("Publish post");
  expect(await screen.findByText("Private note")).toBeTruthy();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ body: JSON.stringify({ text: "Private note", visibility: "private" }) }));
});

it("retains post text, reuses the retry key, and handles rate limits and community restrictions", async () => {
  const save = vi.fn().mockReturnValueOnce(fail("RATE_LIMITED", 429, { "Retry-After": "30" }))
    .mockReturnValueOnce(fail("AGE_INELIGIBLE", 403)).mockReturnValue({ ...post, text: "A rally", visibility: "private" });
  mount({ "POST /feed": save });
  await screen.findByText("No posts yet.");
  submit("New post");
  change("Post text", "A rally");
  change("Visibility", "community");
  await userEvent.click(button("Publish post"));
  expect(await screen.findByText("Too many requests. Try again in 30 seconds.")).toBeTruthy();
  expect(document.activeElement).toBe(button("Try again"));
  submit("Try again");
  expect(await screen.findByText("Community posting is unavailable for this account. You can still save private posts.")).toBeTruthy();
  expect(field("Post text").value).toBe("A rally");
  expect(writeKey(save.mock.calls[0][0])).toBeTruthy();
  expect(writeKey(save.mock.calls[1][0])).toBe(writeKey(save.mock.calls[0][0]));
  change("Visibility", "private");
  submit("Try again");
  expect(await screen.findByText("Post saved.")).toBeTruthy();
  expect(writeKey(save.mock.calls[2][0])).not.toBe(writeKey(save.mock.calls[1][0]));
});

it("gives and removes kudos, leaves counts unchanged on restriction, and loads and appends comments", async () => {
  const give = vi.fn().mockReturnValueOnce(fail("MINOR_SOCIAL_RESTRICTED", 403)).mockImplementation(noContent);
  const remove = vi.fn(noContent);
  const older = { ...comment, id: "comment-2", text: "Nice point" };
  const save = vi.fn().mockReturnValueOnce(fail()).mockReturnValue({ ...comment, id: "comment-3", text: "Thanks" });
  mount({
    "/feed": () => page([{ ...post, commentCount: 2 }]),
    "PUT /feed/posts/post-1/kudos": give, "DELETE /feed/posts/post-1/kudos": remove,
    "/feed/posts/post-1": vi.fn()
      .mockReturnValueOnce({ ...post, kudosCount: 7, viewerHasKudos: true, commentCount: 2 })
      .mockReturnValueOnce({ ...post, kudosCount: 6, commentCount: 2 }),
    "/feed/posts/post-1/comments": () => page([comment], "more"),
    "/feed/posts/post-1/comments?cursor=more": () => page([older]),
    "POST /feed/posts/post-1/comments": save,
  });
  await screen.findByText(post.text);
  const toggle = button("2 kudos — not given");
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  await userEvent.click(toggle);
  expect(await screen.findByText("Giving kudos is unavailable for this account.")).toBeTruthy();
  expect(document.activeElement).toBe(toggle);
  submit("2 kudos — not given");
  expect((await screen.findByRole("button", { name: "7 kudos — given" })).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("Kudos given.", { selector: '[role="status"]' })).toBeTruthy();
  submit("7 kudos — given");
  expect((await screen.findByRole("button", { name: "6 kudos — not given" })).getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByText("Kudos removed.")).toBeTruthy();
  expect(give).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledOnce();
  expect(button("2 comments").getAttribute("aria-expanded")).toBe("false");
  submit("2 comments");
  expect(button("2 comments").getAttribute("aria-expanded")).toBe("true");
  expect(await screen.findByText(comment.text)).toBeTruthy();
  await userEvent.click(button("Load more comments"));
  const firstAddedComment = (await screen.findByText(older.text)).closest("li");
  expect(screen.queryByRole("button", { name: "Load more comments" })).toBeNull();
  expect(firstAddedComment?.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(firstAddedComment);
  expect(field("Comment").getAttribute("maxlength")).toBe("1000");
  submit("Post comment");
  expect(document.activeElement).toBe(field("Comment"));
  change("Comment", " Thanks ");
  await userEvent.click(button("Post comment"));
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(document.activeElement).toBe(retry);
  expect(field("Comment").value).toBe(" Thanks ");
  fireEvent.click(retry);
  expect(await screen.findByText("Thanks")).toBeTruthy();
  expect(button("3 comments").getAttribute("aria-expanded")).toBe("true");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ body: JSON.stringify({ text: "Thanks" }) }));
  expect(writeKey(save.mock.calls[0][0])).toBe(writeKey(save.mock.calls[1][0]));
});

it("confirms deletion of owned posts, preserves the card on error, and removes it on retry", async () => {
  Object.assign(HTMLDialogElement.prototype, {
    close(this: HTMLDialogElement) { this.removeAttribute("open"); },
    showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
  const remove = vi.fn().mockReturnValueOnce(fail()).mockImplementation(noContent);
  mount({ "/feed": () => page([{ ...post, viewerIsAuthor: true }]), "DELETE /feed/posts/post-1": remove });
  await screen.findByText(post.text);
  submit("Delete post");
  const dialog = screen.getByRole("dialog", { name: "Delete this post?" });
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Go back" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete post" }));
  expect(await within(dialog).findByText("We couldn't delete your post. Try again.")).toBeTruthy();
  expect(screen.getByText(post.text)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete post" }));
  expect(await screen.findByText("Post deleted.")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(post.text)).toBeNull();
  expect(screen.getByText("No posts yet.")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Feed" }).parentElement));
});

it("removes refreshed kudos on the first press when the feed snapshot is stale", async () => {
  const give = vi.fn(noContent);
  const remove = vi.fn(noContent);
  const fresh = { ...post, viewerHasKudos: true, kudosCount: 5, commentCount: 4 };
  const detail = vi.fn().mockReturnValueOnce(fresh).mockReturnValueOnce({ ...fresh, viewerHasKudos: false, kudosCount: 4 });
  mount({
    "/feed": () => page([post]), "/feed/posts/post-1": detail,
    "PUT /feed/posts/post-1/kudos": give, "DELETE /feed/posts/post-1/kudos": remove,
  });
  await screen.findByRole("button", { name: "2 kudos — not given", pressed: false });
  submit("View post");
  const kudos = await screen.findByRole("button", { name: "5 kudos — given", pressed: true });
  expect(button("4 comments")).toBeTruthy();
  await userEvent.click(kudos);
  expect(await screen.findByRole("button", { name: "4 kudos — not given", pressed: false })).toBeTruthy();
  expect(remove).toHaveBeenCalledOnce();
  expect(give).not.toHaveBeenCalled();
  submit("Close post details");
  expect(button("4 kudos — not given")).toBeTruthy();
  expect(button("4 comments")).toBeTruthy();
});

it("refreshes post detail, retries network failures, and hides a now-unavailable thread", async () => {
  const detail = vi.fn().mockRejectedValueOnce(new TypeError("offline"))
    .mockReturnValueOnce({ ...post, text: "Current rally" });
  mount({
    "/feed": () => page([post]),
    "/feed/posts/post-1": detail,
    "/feed/posts/post-1/comments": () => fail("POST_NOT_FOUND", 404),
  });
  await screen.findByText(post.text);
  submit("View post");
  expect(await screen.findByText("We couldn't load this post.")).toBeTruthy();
  submit("Try again");
  expect(await screen.findByText("Current rally")).toBeTruthy();
  submit("1 comments");
  expect(await screen.findByText("This post is unavailable.")).toBeTruthy();
  expect(screen.queryByText("Current rally")).toBeNull();
  expect(screen.queryByText(post.text)).toBeNull();
  expect(screen.queryByLabelText("Comment")).toBeNull();
});

it("reopens a private session for a minor and handles a scoped missing session", async () => {
  const detail = vi.fn().mockReturnValueOnce({ ...session, distanceMeters: 1000 })
    .mockReturnValueOnce(fail("SESSION_NOT_FOUND", 404));
  mount({ "/sessions": () => page([session]), "/sessions/session-1": detail }, true);
  await screen.findByText("No posts yet.");
  fireEvent.click(tab("My sessions"));
  const opener = await screen.findByRole("button", { name: "View session" });
  await userEvent.click(opener);
  expect(await screen.findByText("Distance: 1000 meters")).toBeTruthy();
  submit("Back to sessions");
  await waitFor(() => expect(document.activeElement).toBe(opener));
  submit("View session");
  expect(await screen.findByText("This session is unavailable.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(detail).toHaveBeenCalledTimes(2);
});

it("rejects a nonexistent spring-forward start time instead of saving a shifted session", async () => {
  vi.stubEnv("TZ", "America/New_York");
  try {
    const save = vi.fn();
    mount({ "POST /sessions": save });
    await screen.findByText("No posts yet.");
    fireEvent.click(screen.getAllByRole("button", { name: "Log a session" })[0]);
    change("Date", "2026-03-08");
    change("Start time", "02:30");
    change("End time", "03:45");
    submit("Save session");
    expect(screen.getByText("Enter a valid start time.")).toBeTruthy();
    expect(field("Start time").getAttribute("aria-invalid")).toBe("true");
    expect(field("Start time").value).toBe("02:30");
    expect(save).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("explains missing activity health consent and saves without metrics only after the user chooses to", async () => {
  const save = vi.fn<(init?: RequestInit) => unknown>()
    .mockReturnValueOnce(fail("CONSENT_REQUIRED", 403))
    .mockReturnValueOnce(fail("CONSENT_REQUIRED", 403))
    .mockImplementation((init) => ({ id: "saved", createdAt, ...JSON.parse(String(init?.body)) }));
  const fetch = mount({ "POST /sessions": save });
  await screen.findByText("No posts yet.");
  submit("Log a session");
  change("Date", "2026-12-27");
  change("End time", "10:00");
  fireEvent.click(screen.getByRole("checkbox", { name: /Include optional health metrics/ }));
  change("Distance (meters)", "500");
  change("Calories burned", "0");
  submit("Save session");

  expect(await screen.findByText(/Saving distance or calories requires activity health consent/, { selector: '[role="alert"]' })).toBeTruthy();
  expect(field("Distance (meters)").value).toBe("500");
  expect(save).toHaveBeenCalledOnce();
  const first = save.mock.calls[0][0];
  expect(JSON.parse(String(first?.body))).toMatchObject({ distanceMeters: 500, caloriesBurned: 0 });

  field("Distance (meters)").focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1][0]?.body).toBe(first?.body);
  expect(writeKey(save.mock.calls[1][0])).toBe(writeKey(first));
  expect(await screen.findByText(/Saving distance or calories requires activity health consent/, { selector: '[role="alert"]' })).toBeTruthy();
  await waitFor(() => expect(button("Save without metrics").hasAttribute("disabled")).toBe(false));

  expect(button("Save without metrics").getAttribute("type")).toBe("button");
  submit("Save without metrics");
  expect(await screen.findByText("Session saved.")).toBeTruthy();
  expect(save).toHaveBeenCalledTimes(3);
  const fallback = save.mock.calls[2][0];
  expect(JSON.parse(String(fallback?.body))).toEqual({ ...JSON.parse(String(first?.body)), distanceMeters: null, caloriesBurned: null });
  expect(writeKey(fallback)).not.toBe(writeKey(first));
  expect(fetch.mock.calls.some(([path]) => path.includes("/consent"))).toBe(false);
});

it("keeps keyboard focus and the draft when saving without metrics fails, and retries without metrics", async () => {
  let rejectFallback!: (error: Error) => void;
  const save = vi.fn<(init?: RequestInit) => unknown>()
    .mockReturnValueOnce(fail("CONSENT_REQUIRED", 403))
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectFallback = reject; }))
    .mockImplementation((init) => ({ id: "saved", createdAt, ...JSON.parse(String(init?.body)) }));
  mount({ "POST /sessions": save });
  await screen.findByText("No posts yet.");
  submit("Log a session");
  change("Date", "2026-12-27");
  change("End time", "10:00");
  fireEvent.click(screen.getByRole("checkbox", { name: /Include optional health metrics/ }));
  change("Distance (meters)", "500");
  change("Calories burned", "0");
  submit("Save session");

  const fallback = await screen.findByRole("button", { name: "Save without metrics" });
  fallback.focus();
  await userEvent.keyboard("{Enter}");
  expect(save).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(fallback);
  await userEvent.keyboard("{Enter}");
  expect(save).toHaveBeenCalledTimes(2);
  await act(async () => rejectFallback(new TypeError("Failed to fetch")));

  expect(await screen.findByText("We couldn't save your session.")).toBeTruthy();
  expect(document.activeElement).toBe(fallback);
  expect(field("Distance (meters)").value).toBe("500");
  expect(field("Calories burned").value).toBe("0");

  await userEvent.keyboard("{Enter}");
  expect(await screen.findByText("Session saved.")).toBeTruthy();
  expect(save).toHaveBeenCalledTimes(3);
  const request = save.mock.calls[1][0];
  const retry = save.mock.calls[2][0];
  expect(JSON.parse(String(retry?.body))).toMatchObject({ distanceMeters: null, caloriesBurned: null });
  expect(retry?.body).toBe(request?.body);
  expect(writeKey(retry)).toBe(writeKey(request));
});

it("validates session times and consent-gated metrics, retains fields on failure, and prepends a successful retry", async () => {
  let resolveSave!: (value: unknown) => void;
  const save = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve; }))
    .mockImplementation((init?: RequestInit) => ({ id: "saved", createdAt, ...JSON.parse(String(init?.body)) }));
  mount({ "/sessions": () => page([session]), "POST /sessions": save });
  await screen.findByText("No posts yet.");
  fireEvent.click(tab("My sessions"));
  await screen.findByText("60 minutes");
  submit("Log a session");
  expect(field("Start time").value).toBe("09:00");
  expect(field("Date").value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  change("Date", "2026-12-27");
  change("Start time", "13:25");
  change("End time", "13:25");
  submit("Save session");
  expect(screen.getByText("End time must be after start time.").id).toBeTruthy();
  expect(field("End time").getAttribute("aria-invalid")).toBe("true");
  expect(field("End time").getAttribute("aria-describedby")).toContain(screen.getByText("End time must be after start time.").id);
  expect(document.activeElement).toBe(field("End time"));
  expect(field("Date").value).toBe("2026-12-27");
  expect(field("Start time").value).toBe("13:25");
  expect(field("End time").value).toBe("13:25");
  expect(screen.queryByLabelText("Distance (meters)")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /Include optional health metrics/ }));
  change("End time", "14:00");
  change("Distance (meters)", "-5");
  change("Calories burned", "0");
  submit("Save session");
  expect(field("Distance (meters)").getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(field("Distance (meters)"));
  expect(save).not.toHaveBeenCalled();
  change("Distance (meters)", "500");
  const saveButton = button("Save session");
  await userEvent.click(saveButton);
  expect(screen.getByText("Saving session", { selector: '[role="status"]' })).toBeTruthy();
  expect(saveButton.getAttribute("aria-disabled")).toBe("true");
  expect(saveButton.hasAttribute("disabled")).toBe(false);
  fireEvent.click(saveButton);
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  await act(async () => resolveSave(fail()));
  expect(await screen.findByText("We couldn't save your session.")).toBeTruthy();
  expect(document.activeElement).toBe(button("Try again"));
  expect(field("Distance (meters)").value).toBe("500");
  expect(field("Calories burned").value).toBe("0");
  expect(field("End time").value).toBe("14:00");
  submit("Try again");
  expect(await screen.findByText("Session saved.")).toBeTruthy();
  const input = JSON.parse(save.mock.calls[1][0].body);
  expect(input).toEqual({ startsAt: new Date("2026-12-27T13:25").toISOString(), endsAt: new Date("2026-12-27T14:00").toISOString(), distanceMeters: 500, caloriesBurned: 0 });
  expect(writeKey(save.mock.calls[1][0])).toBe(writeKey(save.mock.calls[0][0]));
  expect(within(screen.getByRole("tabpanel")).getAllByRole("listitem")[0].textContent).toContain("Distance: 500 meters");
  submit("Log a session");
  expect(field("End time").value).toBe("");
  expect(screen.queryByLabelText("Distance (meters)")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  change("Distance (meters)", "700");
  fireEvent.click(screen.getByRole("checkbox"));
  change("Date", "2026-12-27");
  change("End date (optional)", "2026-12-28");
  change("End time", "00:30");
  submit("Save session");
  await waitFor(() => expect(save).toHaveBeenCalledTimes(3));
  expect(JSON.parse(save.mock.calls[2][0].body)).toMatchObject({ distanceMeters: null, caloriesBurned: null });
  expect(JSON.parse(save.mock.calls[2][0].body).endsAt).toBe(new Date("2026-12-28T00:30").toISOString());
});
