"use client";

import { Badge, Button, Card, EmptyState, Pill, Tabs, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api, type ActivitySession, type FeedComment, type FeedPost, type FeedVisibility } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { useAccount } from "./AppShell";
import { useFeedPages, useFeedWrite } from "./feedState";
import { Confirm, day, Feedback, Panel, SelectField, StepTitle, time } from "./Phase2";
import { SessionLog } from "./SessionLog";

function socialError(error: unknown, fallback: string, restricted: string) {
  if (!(error instanceof AuthError)) return fallback;
  if (error.code === "AGE_INELIGIBLE" || error.code === "MINOR_SOCIAL_RESTRICTED") return restricted;
  if (error.code !== "RATE_LIMITED") return fallback;
  const retry = error.retryAfter?.trim();
  if (retry && /^\d+$/.test(retry)) return `Too many requests. Try again in ${retry} seconds.`;
  const retryDate = retry && Date.parse(retry);
  if (typeof retryDate === "number" && Number.isFinite(retryDate)) {
    return `Too many requests. Try again in ${Math.max(0, Math.ceil((retryDate - Date.now()) / 1000))} seconds.`;
  }
  return "Too many requests. Try again later.";
}

function Pager<T extends { id: string }>({ pages, loading, error, more = "Load more" }: {
  pages: ReturnType<typeof useFeedPages<T>>; loading: string; error: string; more?: string;
}) {
  return <>
    <Feedback loading={pages.loading ? loading : undefined} error={pages.failed ? error : undefined}
      status={pages.added && `${pages.added.count} ${pages.added.count === 1 ? "item" : "items"} added.`} />
    {pages.loading && pages.items.length === 0 && <div aria-hidden="true"><Panel>
      <div className="cs-feed-skeleton" /><div className="cs-feed-skeleton" />
    </Panel></div>}
    {(pages.cursor !== null || pages.failed) && <div className="cs-row cs-tabs">
      <button type="button" aria-disabled={pages.loading || undefined}
        onClick={(event) => { if (!pages.loading) void pages.next(event.currentTarget); }}>{pages.failed ? "Try again" : more}</button>
    </div>}
  </>;
}

function NewPost({ isMinor, onSaved, onClose }: { isMinor: boolean; onSaved: (post: FeedPost) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [visibility, setVisibility] = useState<FeedVisibility>("private");
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState("");
  const { busy, run } = useFeedWrite();
  const id = useId();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setInvalid(!text.trim());
    if (!text.trim()) return;
    const input = { text: text.trim(), visibility: isMinor ? "private" as const : visibility };
    void run(input, (key) => api.createFeedPost(input, key), onSaved, (failure) => {
      setError(socialError(failure, "We couldn't save your post.", "Community posting is unavailable for this account. You can still save private posts."));
    });
  }

  return <Panel>
    <StepTitle>New post</StepTitle>
    <form onSubmit={submit} noValidate>
      <fieldset className="cs-fieldset cs-stack" disabled={busy}>
        <div className="cs-field">
          <label htmlFor={id}>Post text</label>
          <textarea id={id} value={text} required maxLength={2000} onChange={(event) => {
            setText(event.target.value);
            setInvalid(false);
          }} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined} />
          {invalid && <span role="alert" className="cs-field-error" id={`${id}-error`}>Enter text for your post.</span>}
        </div>
        <SelectField label="Visibility" value={isMinor ? "private" : visibility} onChange={(value) => setVisibility(value as FeedVisibility)}
          options={isMinor ? [["private", "Private — only you"]] :
            [["private", "Private — only you"], ["community", "Community — visible to eligible players"]]} />
        <Feedback loading={busy ? "Saving post" : undefined} error={error} />
        <div className="cs-row cs-cta">
          <Button type="submit" loading={busy}>{error ? "Try again" : "Save post"}</Button>
          <Button variant="secondary" onPress={onClose}>Cancel</Button>
        </div>
      </fieldset>
    </form>
  </Panel>;
}

function Comments({ postId, enabled, isMinor, onComment }: {
  postId: string; enabled: boolean; isMinor: boolean; onComment: () => void;
}) {
  const load = useCallback((query?: { cursor: string }) => api.feedComments(postId, query), [postId]);
  const pages = useFeedPages(load, enabled);
  const { busy, run } = useFeedWrite();
  const [created, setCreated] = useState<FeedComment[]>([]);
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const id = useId();
  const comments = [...pages.items, ...created.filter(({ id }) => !pages.items.some((comment) => comment.id === id))];
  const focusId = pages.added?.focusId;
  const firstAddedComment = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (focusId) firstAddedComment.current?.focus();
  }, [focusId]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isMinor) return;
    setError("");
    setStatus("");
    setInvalid(!text.trim());
    if (!text.trim()) return;
    const input = { text: text.trim() };
    void run(input, (key) => api.createFeedComment(postId, input, key), (comment) => {
      setCreated((previous) => [...previous, comment]);
      setText("");
      setStatus("Comment posted.");
      onComment();
    }, (failure) => setError(socialError(failure, "We couldn't save your comment.", "Commenting is unavailable for this account.")));
  }

  return <div className="cs-stack">
    {comments.length > 0 && <ul className="cs-list cs-stack">{comments.map((comment) => <li key={comment.id} className="cs-stack"
      tabIndex={-1} ref={comment.id === focusId ? firstAddedComment : undefined}>
      <div className="cs-row"><Text variant="label">{comment.authorDisplayName}</Text>
        <Text variant="caption"><time dateTime={comment.createdAt}>{day(comment.createdAt)} at {time(comment.createdAt)}</time></Text></div>
      <p className="cs-feed-text"><Text>{comment.text}</Text></p>
    </li>)}</ul>}
    {!pages.loading && !pages.failed && comments.length === 0 && <Text>No comments yet.</Text>}
    <Pager pages={pages} loading="Loading comments…" error="We couldn't load comments." more="Load more comments" />
    {!isMinor && <form className="cs-stack" onSubmit={submit} noValidate>
      <div className="cs-field">
        <label htmlFor={id}>Comment</label>
        <textarea id={id} required maxLength={1000} value={text} disabled={busy} onChange={(event) => {
          setText(event.target.value);
          setInvalid(false);
        }} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined} />
        {invalid && <span role="alert" id={`${id}-error`} className="cs-field-error">Enter text for your comment.</span>}
      </div>
      <Feedback loading={busy ? "Posting comment" : undefined} error={error} status={status} />
      <div className="cs-cta"><Button type="submit" loading={busy}>{error ? "Try again" : "Post comment"}</Button></div>
    </form>}
  </div>;
}

function PostCard({ post, isMinor, onDeleted, onUpdate }: {
  post: FeedPost; isMinor: boolean; onDeleted: () => void; onUpdate: (update: (post: FeedPost) => FeedPost) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [visited, setVisited] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [kudosError, setKudosError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const kudos = useFeedWrite();
  const deletion = useFeedWrite();
  const commentsId = useId();

  function toggleKudos() {
    const give = !post.viewerHasKudos;
    if (isMinor && give) return;
    setKudosError("");
    void kudos.run({ give }, (key) => give ? api.giveFeedKudos(post.id, key) : api.removeFeedKudos(post.id, key), () => {
      onUpdate((current) => ({ ...current, viewerHasKudos: give, kudosCount: current.kudosCount + (give ? 1 : -1) }));
    }, (failure) => setKudosError(socialError(failure, "We couldn't update kudos. Try again.", "Giving kudos is unavailable for this account.")));
  }

  function deletePost() {
    setDeleteError("");
    void deletion.run({}, (key) => api.deleteFeedPost(post.id, key), onDeleted, () => setDeleteError("We couldn't delete your post. Try again."));
  }

  return <Card><div className="cs-stack">
    <div className="cs-row cs-between">
      <Text variant="subheading">{post.authorDisplayName}</Text>
      <Badge>{post.visibility === "private" ? "Private" : "Community"}</Badge>
    </div>
    <Text variant="caption"><time dateTime={post.createdAt}>{day(post.createdAt)} at {time(post.createdAt)}</time></Text>
    <p className="cs-feed-text"><Text>{post.text}</Text></p>
    {(post.visibility === "community" || post.viewerIsAuthor) && <div className="cs-row cs-tabs">
      {post.visibility === "community" && <>
        <Pill selected={post.viewerHasKudos} disabled={kudos.busy || (isMinor && !post.viewerHasKudos)} onPress={toggleKudos}>{post.kudosCount} kudos</Pill>
        <button type="button" aria-expanded={expanded} aria-controls={commentsId} onClick={() => {
          setExpanded(!expanded);
          setVisited(true);
        }}>{post.commentCount} comments</button>
      </>}
      {post.viewerIsAuthor && <Button variant="ghost" onPress={() => { setDeleteError(""); setConfirm(true); }}>Delete post</Button>}
    </div>}
    {kudosError && <Feedback error={kudosError} />}
    {post.visibility === "community" && <div id={commentsId} hidden={!expanded}>
      {visited && <Comments postId={post.id} enabled={visited} isMinor={isMinor}
        onComment={() => onUpdate((current) => ({ ...current, commentCount: current.commentCount + 1 }))} />}
    </div>}
    {confirm && <Confirm title="Delete this post?" confirm="Delete post" busy={deletion.busy} busyLabel="Deleting post"
      onConfirm={deletePost} onClose={() => setConfirm(false)}>
      <Text>This removes your post from the feed.</Text>
      <Feedback error={deleteError} />
    </Confirm>}
  </div></Card>;
}

function SessionCard({ session }: { session: ActivitySession }) {
  const minutes = (Date.parse(session.endsAt) - Date.parse(session.startsAt)) / 60_000;
  return <Panel>
    <Text variant="subheading"><time dateTime={session.startsAt}>{day(session.startsAt)}</time></Text>
    <Text>{time(session.startsAt)} – {day(session.endsAt) !== day(session.startsAt) && `${day(session.endsAt)} at `}{time(session.endsAt)}</Text>
    <Text>{minutes} {minutes === 1 ? "minute" : "minutes"}</Text>
    {session.distanceMeters !== null && <Text>Distance: {session.distanceMeters} meters</Text>}
    {session.caloriesBurned !== null && <Text>Calories burned: {session.caloriesBurned}</Text>}
  </Panel>;
}

const tabs = [{ id: "activity", label: "Activity feed" }, { id: "sessions", label: "My sessions" }];

export function Feed() {
  const account = useAccount();
  if (!account?.roles.includes("player")) return <>
    <Text variant="display">Feed</Text>
    <Panel>
      <Text>Feed and session logging are available for player accounts.</Text>
      <div><Link className="cs-link cs-action" href="/coach">Coach Dashboard</Link></div>
    </Panel>
  </>;
  return <PlayerFeed isMinor={account.isMinor} />;
}

function PlayerFeed({ isMinor }: { isMinor: boolean }) {
  const prefix = useId();
  const [tab, setTab] = useState("activity");
  const [sessionsVisited, setSessionsVisited] = useState(false);
  const [editor, setEditor] = useState<"session" | "post" | null>(null);
  const [status, setStatus] = useState("");
  const feed = useFeedPages(api.feed, true);
  const sessions = useFeedPages(api.sessions, sessionsVisited);
  const activityPanel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const logShortcut = useRef<HTMLDivElement>(null);
  const feedFocus = feed.added?.focusId;
  const sessionFocus = sessions.added?.focusId;

  useEffect(() => {
    if (feedFocus) document.getElementById(`${prefix}-post-${feedFocus}`)?.focus();
  }, [feedFocus, prefix]);
  useEffect(() => {
    if (sessionFocus) document.getElementById(`${prefix}-session-${sessionFocus}`)?.focus();
  }, [sessionFocus, prefix]);

  function selectTab(next: string) {
    setTab(next);
    if (next === "sessions") setSessionsVisited(true);
  }

  function open(next: "session" | "post") {
    if (editor) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setStatus("");
    setEditor(next);
  }

  function closeEditor(nextTab = tab) {
    setEditor(null);
    const panel = opener.current?.closest('[role="tabpanel"]');
    if (opener.current?.isConnected && (!panel || (nextTab === tab && !panel.hasAttribute("hidden")))) opener.current.focus();
    else logShortcut.current?.querySelector("button")?.focus();
  }

  function sessionSaved(session: ActivitySession) {
    sessions.setItems((previous) => [session, ...previous.filter(({ id }) => id !== session.id)]);
    selectTab("sessions");
    closeEditor("sessions");
    setStatus("Session saved.");
  }

  function postSaved(post: FeedPost) {
    feed.setItems((previous) => [post, ...previous.filter(({ id }) => id !== post.id)]);
    selectTab("activity");
    closeEditor("activity");
    setStatus("Post saved.");
  }

  return <>
    <Text variant="display">Feed</Text>
    {isMinor && <Text>Your activity is private.</Text>}
    <div className="cs-row cs-cta" ref={logShortcut}>
      <Button onPress={() => open("session")}>Log a session</Button>
      <Button variant="secondary" onPress={() => open("post")}>New post</Button>
    </div>
    <Feedback status={status} />
    {editor === "session" && <SessionLog onSaved={sessionSaved} onClose={() => closeEditor()} />}
    {editor === "post" && <NewPost isMinor={isMinor} onSaved={postSaved} onClose={() => closeEditor()} />}
    <Tabs items={tabs} value={tab} onChange={selectTab} idPrefix={prefix} accessibilityLabel="Feed views" />
    <section ref={activityPanel} role="tabpanel" id={`${prefix}-panel-activity`} aria-labelledby={`${prefix}-tab-activity`}
      hidden={tab !== "activity"} tabIndex={0}>
      <div className="cs-stack">
        {!feed.loading && !feed.failed && feed.items.length === 0 && <Panel>
          <EmptyState title="No activity yet." actionLabel="Log a session" onAction={() => open("session")} />
        </Panel>}
        {feed.items.length > 0 && <ul className="cs-list cs-stack">{feed.items.map((post) =>
          <li id={`${prefix}-post-${post.id}`} key={post.id} tabIndex={-1}>
            <PostCard post={post} isMinor={isMinor} onUpdate={(update) =>
              feed.setItems((previous) => previous.map((item) => item.id === post.id ? update(item) : item))}
            onDeleted={() => {
              feed.setItems((previous) => previous.filter(({ id }) => id !== post.id));
              setStatus("Post deleted.");
              requestAnimationFrame(() => activityPanel.current?.focus());
            }} />
          </li>)}</ul>}
        <Pager pages={feed} loading="Loading activity…" error="We couldn't load activity." />
      </div>
    </section>
    <section role="tabpanel" id={`${prefix}-panel-sessions`} aria-labelledby={`${prefix}-tab-sessions`}
      hidden={tab !== "sessions"} tabIndex={0}>
      <div className="cs-stack">
        {!sessions.loading && !sessions.failed && sessions.items.length === 0 && <Panel>
          <EmptyState title="No sessions logged yet." actionLabel="Log a session" onAction={() => open("session")} />
        </Panel>}
        {sessions.items.length > 0 && <ul className="cs-list cs-stack">{sessions.items.map((session) =>
          <li id={`${prefix}-session-${session.id}`} key={session.id} tabIndex={-1}><SessionCard session={session} /></li>)}</ul>}
        <Pager pages={sessions} loading="Loading sessions…" error="We couldn't load your sessions." />
      </div>
    </section>
  </>;
}
