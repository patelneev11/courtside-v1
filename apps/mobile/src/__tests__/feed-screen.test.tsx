import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AccessibilityInfo, Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedPost } from "../api/feed";
import { FeedScreen, type FeedRoute } from "../screens/FeedScreen";
import { apiError } from "./auth-fixtures";

vi.mock("react-native", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-native")>(),
  findNodeHandle: () => null,
}));

const fetchMock = vi.fn<typeof fetch>();
const createdAt = "2027-01-02T18:00:00Z";
const otherPost: FeedPost = {
  id: "post-1", authorDisplayName: "Pat", visibility: "community", text: "Court practice",
  viewerIsAuthor: false, viewerHasKudos: false, kudosCount: 2, commentCount: 1, createdAt,
};
const ownPost: FeedPost = { ...otherPost, id: "my-post", authorDisplayName: "Casey", visibility: "private",
  viewerIsAuthor: true, text: "My private post", kudosCount: 0, commentCount: 0 };
const page = <T,>(items: T[], nextCursor: string | null = null) => Response.json({ items, nextCursor });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const field = (name: string) => screen.getByRole("textbox", { name });
const change = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const requestInit = (index: number) => fetchMock.mock.calls[index]?.[1];
const key = (index: number) => new Headers(requestInit(index)?.headers).get("Idempotency-Key");
const requestPath = (index: number) => {
  const url = new URL(String(fetchMock.mock.calls[index]?.[0]));
  return url.pathname + url.search;
};

function openFeed(isMinor = false, initialRoute?: FeedRoute) {
  const expire = vi.fn();
  fetchMock.mockResolvedValueOnce(page([]));
  render(<FeedScreen token="test" isMinor={isMinor} initialRoute={initialRoute} onSessionExpired={expire} />);
  return expire;
}

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  cleanup();
  Platform.OS = "web";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("feed screens", () => {
  it("retains posts after a failed page and restores scroll when returning from detail", async () => {
    const scrollTo = vi.fn();
    fetchMock.mockResolvedValueOnce(page([otherPost], "opaque/+"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page([ownPost]))
      .mockResolvedValueOnce(Response.json(ownPost));
    render(<FeedScreen token="test" isMinor={false} navigation={{ active: true, getScrollPosition: () => 250, scrollTo }}
      onSessionExpired={vi.fn()} />);
    await screen.findByText(otherPost.text);
    const live = document.querySelector('[aria-live="polite"]');
    expect(live).toBeTruthy();
    click("Load more");
    await screen.findByText("You're offline. Check your connection and try again.");
    expect(screen.getByText(otherPost.text)).toBeTruthy();
    click("Try again");
    await screen.findByText(ownPost.text);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: ownPost.authorDisplayName }));
    expect(live?.textContent).toBe("1 more post loaded.");
    expect(requestPath(1)).toBe("/api/v1/feed?cursor=opaque%2F%2B");
    expect(requestPath(2)).toBe(requestPath(1));
    click("View post by Casey");
    await screen.findByRole("button", { name: "Delete post" });
    expect(screen.queryByRole("heading", { name: "Comments" })).toBeNull();
    await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith(0));
    click("Back to Feed");
    await waitFor(() => expect(scrollTo).toHaveBeenLastCalledWith(250));
  });

  it("focuses the last existing post when the final page adds no items", async () => {
    fetchMock.mockResolvedValueOnce(page([otherPost], "next")).mockResolvedValueOnce(page([otherPost]));
    render(<FeedScreen token="test" isMinor={false} onSessionExpired={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: otherPost.authorDisplayName })));
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("defaults to private, preserves a failed draft, and retries with the original key", async () => {
    openFeed(true);
    await screen.findByText("No posts yet.");
    click("New post");
    expect(screen.getByRole("radio", { name: "Private" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("radio", { name: "Community" })).toBeNull();
    click("Publish post");
    expect(screen.getByText("Enter a post between 1 and 2,000 characters.")).toBeTruthy();
    expect(screen.getByText("Enter a post between 1 and 2,000 characters.").closest('[aria-live="assertive"]')).toBeTruthy();
    expect(field("Post text, required").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field("Post text, required"));
    change("Post text, required", ownPost.text);
    expect(screen.queryByText("Enter a post between 1 and 2,000 characters.")).toBeNull();
    fetchMock.mockResolvedValueOnce(apiError("IDEMPOTENCY_IN_PROGRESS", 409)).mockResolvedValueOnce(Response.json(ownPost, { status: 201 }));
    await act(async () => { click("Publish post"); });
    await screen.findByText(/Your request is still being processed/);
    expect((field("Post text, required") as HTMLTextAreaElement).value).toBe(ownPost.text);
    click("Publish post");
    await screen.findByRole("button", { name: `View post by ${ownPost.authorDisplayName}` });
    await screen.findByText(ownPost.text);
    expect(requestInit(2)?.body).toBe(JSON.stringify({ text: ownPost.text, visibility: "private" }));
    expect(key(1)).toBeTruthy();
    expect(key(2)).toBe(key(1));
  });

  it("explains an age restriction without clearing the draft or retrying the community write as private", async () => {
    openFeed();
    await screen.findByText("No posts yet.");
    click("New post");
    fireEvent.click(screen.getByRole("radio", { name: "Community" }));
    expect(screen.getByRole("radio", { name: "Community" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/Eligible players can see/)).toBeTruthy();
    change("Post text, required", ownPost.text);
    fetchMock.mockResolvedValueOnce(apiError("AGE_INELIGIBLE", 403)).mockResolvedValueOnce(Response.json(ownPost, { status: 201 }));
    click("Publish post");
    await screen.findByText(/Only screened adults/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("radio", { name: "Private" }).getAttribute("aria-checked")).toBe("true");
    expect((field("Post text, required") as HTMLTextAreaElement).value).toBe(ownPost.text);
    click("Publish post");
    await screen.findByText(ownPost.text);
    expect(key(1)).not.toBe(key(2));
  });

  it("preserves Unicode drafts and validates post length in code points", async () => {
    openFeed();
    await screen.findByText("No posts yet.");
    click("New post");
    const input = field("Post text, required") as HTMLTextAreaElement;
    const atLimit = "🎾".repeat(2000);
    const overLimit = `${atLimit}🎾`;
    expect(input.hasAttribute("maxlength")).toBe(false);
    change("Post text, required", overLimit);
    expect(input.value).toBe(overLimit);
    expect(screen.getByText(`${(2001).toLocaleString()} / ${(2000).toLocaleString()} characters`)).toBeTruthy();
    click("Publish post");
    expect(screen.getByText("Enter a post between 1 and 2,000 characters.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    change("Post text, required", atLimit);
    fetchMock.mockResolvedValueOnce(Response.json(ownPost, { status: 201 }));
    click("Publish post");
    await screen.findByText(ownPost.text);
    expect(JSON.parse(String(requestInit(1)?.body)).text).toBe(atLimit);
  });

  it("withdraws kudos after lost add eligibility and displays server counts", async () => {
    fetchMock.mockResolvedValueOnce(page([otherPost]))
      .mockResolvedValueOnce(Response.json({ ...otherPost, viewerHasKudos: true }))
      .mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ ...otherPost, kudosCount: 1 }));
    render(<FeedScreen token="test" isMinor onSessionExpired={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "View post by Pat" }));
    await screen.findByText("No comments yet.");
    expect(button("Remove kudos").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Post comment" })).toBeNull();
    click("Remove kudos");
    await screen.findByText("1 kudos · 1 comment");
    expect(requestInit(3)?.method).toBe("DELETE");
    expect(screen.queryByRole("button", { name: "Give kudos" })).toBeNull();
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe("Kudos removed.");
  });

  it("shows the same unavailable state for a hidden post without rendering its previous body", async () => {
    fetchMock.mockResolvedValueOnce(page([otherPost])).mockResolvedValueOnce(apiError("POST_NOT_FOUND", 404));
    render(<FeedScreen token="test" isMinor={false} onSessionExpired={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "View post by Pat" }));
    await screen.findByRole("alert", { name: "" });
    expect(screen.getByText("This post is unavailable.")).toBeTruthy();
    click("Back to Feed");
    expect(screen.getByText("No posts yet.")).toBeTruthy();
    expect(screen.queryByText(otherPost.text)).toBeNull();
  });

  it("confirms deletion and announces it once on iOS", async () => {
    fetchMock.mockResolvedValueOnce(page([ownPost])).mockResolvedValueOnce(Response.json(ownPost))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    render(<FeedScreen token="test" isMinor={false} onSessionExpired={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "View post by Casey" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete post" }));
    const dialog = await screen.findByRole("dialog");
    Platform.OS = "ios";
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete post" }));
    await screen.findByText("No posts yet.");
    expect(announce.mock.calls.filter(([message]) => message === "Post deleted.")).toHaveLength(1);
  });

  it("routes an expired session back through the caller", async () => {
    const expire = vi.fn();
    const initialRoute: FeedRoute = { name: "post", id: "post-1" };
    fetchMock.mockImplementation(async (url) => String(url).endsWith("/feed") ? page([]) : apiError("UNAUTHENTICATED", 401));
    render(<FeedScreen token="test" isMinor={false} initialRoute={initialRoute} onSessionExpired={expire} />);
    await waitFor(() => expect(expire).toHaveBeenCalledWith({ name: "post", id: "post-1" }));
  });
});

describe("private sessions and safety", () => {
  const later = "2027-01-03T18:00:00Z";
  const session = { id: "session-1", startsAt: createdAt, endsAt: "2027-01-02T19:00:00Z", distanceMeters: null, caloriesBurned: null, createdAt };
  const comment = { id: "comment-1", authorDisplayName: "Pat", text: "First comment", createdAt };
  const block = { id: "block-1", displayLabel: "First player", createdAt };

  it.each([
    { route: { name: "post", id: otherPost.id }, path: "/feed/posts/post-1/comments",
      initial: comment, added: { ...comment, id: "comment-2", authorDisplayName: "Casey" }, name: "Casey" },
    { route: { name: "sessions" }, path: "/sessions",
      initial: session, added: { ...session, id: "session-2", startsAt: later, endsAt: "2027-01-03T19:00:00Z" },
      name: new Date(later).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) },
    { route: { name: "safety" }, path: "/safety/blocks",
      initial: block, added: { ...block, id: "block-2", displayLabel: "Second player" }, name: "Second player" },
  ] as const)("focuses the first new row after the final page of $path", async ({ route, path, initial, added, name }) => {
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/api/v1" + path) {
        return url.searchParams.has("cursor") ? page([initial, added, { ...added, id: "extra" }]) : page([initial], "next");
      }
      return url.pathname === "/api/v1/feed/posts/post-1" ? Response.json(otherPost) : page([]);
    });
    render(<FeedScreen token="test" isMinor={false} initialRoute={route} onSessionExpired={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole("heading", { name })[0]));
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("validates time and units, then saves a private session without creating a post", async () => {
    openFeed(true);
    await screen.findByText("No posts yet.");
    fetchMock.mockResolvedValueOnce(page([]));
    click("Log a session");
    await screen.findByText("No sessions yet.");
    click("Log a session");
    expect(screen.getByText("Only you can see this session.")).toBeTruthy();
    expect(screen.getByText(/Time zone:/)).toBeTruthy();
    change("Start date and time, required", "2027-01-02 17:00");
    change("End date and time, required", "2027-01-02 16:00");
    click("Save session");
    expect(screen.getByText("End date and time must be after the start.")).toBeTruthy();
    expect(document.activeElement).toBe(field("End date and time, required"));
    change("End date and time, required", "2027-01-02 18:00");
    change("Distance (m)", "-1");
    click("Save session");
    expect(screen.getByText(/whole number of meters/)).toBeTruthy();
    change("Distance (m)", "0");
    const session = { id: "session-1", startsAt: createdAt, endsAt: "2027-01-02T19:00:00Z", distanceMeters: 0, caloriesBurned: null, createdAt };
    fetchMock.mockImplementation(async (_url, request) => request?.method === "POST"
      ? Response.json(session, { status: 201 })
      : String(_url).endsWith("/sessions/session-1") ? Response.json(session) : page([session]));
    click("Save session");
    await screen.findByRole("heading", { name: "Session details" });
    expect(await screen.findByText("Not recorded")).toBeTruthy();
    expect(screen.getByText("0 m")).toBeTruthy();
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe("Session saved.");
    expect(requestPath(2)).toBe("/api/v1/sessions");
    expect(JSON.parse(String(requestInit(2)?.body))).toEqual({
      startsAt: new Date(2027, 0, 2, 17).toISOString(), endsAt: new Date(2027, 0, 2, 18).toISOString(), distanceMeters: 0,
    });
    expect(fetchMock.mock.calls.filter(([, request]) => request?.method === "POST")).toHaveLength(1);
  });

  it("explains a consent rejection and lets the player save without optional health metrics", async () => {
    const basic = { ...session, distanceMeters: null, caloriesBurned: null };
    const posts: RequestInit[] = [];
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === "POST") {
        posts.push(init);
        return posts.length === 1 ? apiError("CONSENT_REQUIRED", 403) : Response.json(basic, { status: 201 });
      }
      return String(url).endsWith(`/sessions/${basic.id}`) ? Response.json(basic) : page([]);
    });
    render(<FeedScreen token="test" isMinor={false} initialRoute={{ name: "sessions" }} onSessionExpired={vi.fn()} />);
    await screen.findByText("No sessions yet.");
    click("Log a session");
    change("Start date and time, required", "2027-01-02 17:00");
    change("End date and time, required", "2027-01-02 18:00");
    change("Distance (m)", "300");
    click("Save session");
    expect(await screen.findByText(/Clear those fields to save without them/)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Distance (m)" }).value).toBe("300");
    change("Distance (m)", "");
    click("Save session");
    await screen.findByRole("heading", { name: "Session details" });
    expect(JSON.parse(String(posts[1]?.body))).not.toHaveProperty("distanceMeters");
    expect(posts[1]?.headers).not.toEqual(posts[0]?.headers);
  });

  it("blocks without stale content and reports the same context without reopening it", async () => {
    fetchMock.mockResolvedValueOnce(page([otherPost])).mockResolvedValueOnce(Response.json(otherPost))
      .mockResolvedValueOnce(page([])).mockResolvedValueOnce(Response.json({ id: "block" })).mockResolvedValueOnce(page([]));
    render(<FeedScreen token="test" isMinor={false} onSessionExpired={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "View post by Pat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Block player" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Block player" }));
    await screen.findByText("No posts yet.");
    expect(screen.queryByText(otherPost.text)).toBeNull();
    expect(requestInit(3)?.body).toBe(JSON.stringify({ kind: "feed_post", id: "post-1" }));
    click("Report this item");
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getAllByRole("radio").every((option) => option.getAttribute("aria-checked") === "false")).toBe(true);
    const firstReason = dialog.getByRole("radio", { name: "Harassment" });
    expect(firstReason.getAttribute("aria-describedby")).toBeNull();
    click("Send report");
    const error = dialog.getByRole("alert");
    expect(error.textContent).toBe("Choose a report reason.");
    expect(error.getAttribute("aria-live")).toBe("assertive");
    expect(document.getElementById(firstReason.getAttribute("aria-describedby") ?? "")?.contains(error)).toBe(true);
    expect(document.activeElement).toBe(firstReason);
    fireEvent.click(dialog.getByRole("radio", { name: "Harassment" }));
    expect(dialog.queryByRole("alert")).toBeNull();
    expect(firstReason.getAttribute("aria-describedby")).toBeNull();
    change("Details (optional)", "Test report");
    fetchMock.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(Response.json({ id: "report-receipt" }, { status: 201 }));
    click("Send report");
    await screen.findByText("You're offline. Check your connection and try again.");
    expect((field("Details (optional)") as HTMLTextAreaElement).value).toBe("Test report");
    click("Send report");
    await screen.findByText("Receipt ID: report-receipt");
    expect(key(5)).toBe(key(6));
    expect(requestInit(6)?.body).toBe(JSON.stringify({
      target: { kind: "feed_post", id: "post-1" }, reason: "harassment", details: "Test report",
    }));
    click("Done");
    await waitFor(() => expect(document.activeElement).toBe(button("Report this item")));
  });

  it("unblocks by the opaque ID and reconciles a missing block", async () => {
    openFeed();
    await screen.findByText("No posts yet.");
    fetchMock.mockResolvedValueOnce(page([{ id: "block", displayLabel: null, createdAt }]));
    click("Blocked players");
    expect(await screen.findByText("Blocked player")).toBeTruthy();
    fetchMock.mockImplementation(async (_url, request) => request?.method === "DELETE" ? apiError("BLOCK_NOT_FOUND", 404) : page([]));
    await act(async () => { click("Unblock Blocked player"); });
    expect(await screen.findByText("This block is unavailable.")).toBeTruthy();
    expect(await screen.findByText("No blocked players.")).toBeTruthy();
    expect(requestPath(2)).toBe("/api/v1/safety/blocks/block");
    expect(key(2)).toBeTruthy();
  });
});
