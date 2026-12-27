"use client";

import { Badge, Button, Card, EmptyState, Tabs, Text } from "@courtside/ui/web";
import Link from "next/link";
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { api, type ActivitySession, type FeedComment, type FeedPost, type FeedVisibility } from "@/lib/api";
import { AuthError } from "@/lib/auth";
import { useAccount } from "./AppShell";
import { useFeedPages, useFeedWrite } from "./feedState";
import { Confirm, day, Feedback, Panel, SelectField, StepTitle, time, useResource } from "./Phase2";
import { SessionLog } from "./SessionLog";

function socialError(error: unknown, fallback: string, restricted: string) {
  if (!(error instanceof AuthError)) return fallback;
  if (error.code === "POST_NOT_FOUND") return "This post is unavailable.";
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
  const textField = useRef<HTMLTextAreaElement>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setInvalid(!text.trim());
    if (!text.trim()) {
      textField.current?.focus();
      return;
    }
    const input = { text: text.trim(), visibility: isMinor ? "private" as const : visibility };
    void run(input, (key) => api.createFeedPost(input, key), onSaved, (failure) => {
      setError(socialError(failure, "We couldn't save your post.", "Community posting is unavailable for this account. You can still save private posts."));
    });
  }

  return <Panel>
    <StepTitle>New post</StepTitle>
    <form onSubmit={submit} noValidate>
      <fieldset className="cs-fieldset cs-stack" aria-disabled={busy || undefined}>
        <div className="cs-field">
          <label htmlFor={id}>Post text</label>
          <textarea ref={textField} id={id} value={text} required maxLength={2000} readOnly={busy} onChange={(event) => {
            setText(event.target.value);
            setInvalid(false);
          }} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined} />
          {invalid && <span role="alert" className="cs-field-error" id={`${id}-error`}>Enter text for your post.</span>}
        </div>
        <SelectField label="Visibility" value={isMinor ? "private" : visibility} onChange={(value) => { if (!busy) setVisibility(value as FeedVisibility); }}
          options={isMinor ? [["private", "Private — only you"]] :
            [["private", "Private — only you"], ["community", "Community — visible to eligible players"]]} />
        <Feedback loading={busy ? "Publishing" : undefined} error={error} />
        <div className="cs-row cs-cta">
          <button className="cs-feed-submit" type="submit" aria-disabled={busy || undefined}>{error ? "Try again" : "Publish post"}</button>
          <Button variant="secondary" onPress={() => { if (!busy) onClose(); }}>Cancel</Button>
        </div>
      </fieldset>
    </form>
  </Panel>;
}

function Comments({ postId, enabled, isMinor, onComment, onUnavailable }: {
  postId: string; enabled: boolean; isMinor: boolean; onComment: () => void; onUnavailable: () => void;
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
  const textField = useRef<HTMLTextAreaElement>(null);
  const comments = [...pages.items, ...created.filter(({ id }) => !pages.items.some((comment) => comment.id === id))];
  const focusId = pages.added?.focusId;
  const firstAddedComment = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (focusId) firstAddedComment.current?.focus();
  }, [focusId]);
  useEffect(() => {
    if (pages.error instanceof AuthError && pages.error.code === "POST_NOT_FOUND") onUnavailable();
  }, [pages.error, onUnavailable]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isMinor || busy) return;
    setError("");
    setStatus("");
    setInvalid(!text.trim());
    if (!text.trim()) {
      textField.current?.focus();
      return;
    }
    const input = { text: text.trim() };
    void run(input, (key) => api.createFeedComment(postId, input, key), (comment) => {
      setCreated((previous) => [...previous, comment]);
      setText("");
      setStatus("Comment posted.");
      onComment();
    }, (failure) => {
      if (failure instanceof AuthError && failure.code === "POST_NOT_FOUND") onUnavailable();
      else setError(socialError(failure, "We couldn't save your comment.", "Commenting is unavailable for this account."));
    });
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
    {!isMinor && <form className="cs-stack cs-feed-form" onSubmit={submit} noValidate>
      <div className="cs-field">
        <label htmlFor={id}>Comment</label>
        <textarea ref={textField} id={id} required maxLength={1000} value={text} readOnly={busy} onChange={(event) => {
          setText(event.target.value);
          setInvalid(false);
        }} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined} />
        {invalid && <span role="alert" id={`${id}-error`} className="cs-field-error">Enter text for your comment.</span>}
      </div>
      <Feedback loading={busy ? "Posting comment" : undefined} error={error} status={status} />
      <div className="cs-cta"><button className="cs-feed-submit" type="submit" aria-disabled={busy || undefined}>{error ? "Try again" : "Post comment"}</button></div>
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
  const [kudosStatus, setKudosStatus] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const detail = useResource(() => api.feedPost(post.id), detailOpen ? post.id : null);
  const freshPost = detail.data;
  const syncPost = useEffectEvent((fresh: FeedPost) => onUpdate(() => fresh));
  useLayoutEffect(() => {
    if (freshPost) syncPost(freshPost);
  }, [freshPost]);
  const postUnavailable = unavailable || (detail.error instanceof AuthError && detail.error.code === "POST_NOT_FOUND");
  const detailId = useId();
  const unavailableNotice = useRef<HTMLDivElement>(null);
  const onUnavailable = useCallback(() => setUnavailable(true), []);
  useEffect(() => {
    if (postUnavailable) unavailableNotice.current?.focus();
  }, [postUnavailable]);
  const kudos = useFeedWrite();
  const kudosUnavailable = detail.loading || kudos.busy || (isMinor && !post.viewerHasKudos);
  const deletion = useFeedWrite();
  const commentsId = useId();

  function toggleKudos() {
    const give = !post.viewerHasKudos;
    if (kudosUnavailable) return;
    setKudosError("");
    setKudosStatus("");
    void kudos.run({ give }, async (key) => {
      if (give) await api.giveFeedKudos(post.id, key);
      else await api.removeFeedKudos(post.id, key);
      return api.feedPost(post.id);
    }, (fresh) => {
      onUpdate((current) => ({ ...current, kudosCount: fresh.kudosCount, viewerHasKudos: fresh.viewerHasKudos }));
      setKudosStatus(fresh.viewerHasKudos ? "Kudos given." : "Kudos removed.");
    }, (failure) => {
      if (failure instanceof AuthError && failure.code === "POST_NOT_FOUND") onUnavailable();
      else setKudosError(socialError(failure, "We couldn't update kudos. Try again.", "Giving kudos is unavailable for this account."));
    });
  }

  function deletePost() {
    setDeleteError("");
    void deletion.run({}, (key) => api.deleteFeedPost(post.id, key), onDeleted, (failure) => {
      if (failure instanceof AuthError && failure.code === "POST_NOT_FOUND") onUnavailable();
      else setDeleteError(socialError(failure, "We couldn't delete your post. Try again.", "Deleting this post is unavailable."));
    });
  }

  if (postUnavailable) return <div tabIndex={-1} ref={unavailableNotice}><Panel><Feedback error="This post is unavailable." /></Panel></div>;

  return <Card><div className="cs-stack">
    <div className="cs-row cs-between">
      <Text variant="subheading">{post.authorDisplayName}</Text>
      <Badge>{post.visibility === "private" ? "Private" : "Community"}</Badge>
    </div>
    <Text variant="caption"><time dateTime={post.createdAt}>{day(post.createdAt)} at {time(post.createdAt)}</time></Text>
    <p className="cs-feed-text"><Text>{post.text}</Text></p>
    <div className="cs-row cs-tabs"><button type="button" aria-expanded={detailOpen} aria-controls={detailId}
      aria-disabled={kudos.busy || undefined} onClick={() => {
        if (kudos.busy) return;
        if (!detailOpen) detail.retry();
        setDetailOpen(!detailOpen);
      }}>{detailOpen ? "Close post details" : "View post"}</button></div>
    <div id={detailId} hidden={!detailOpen}>
      <Feedback loading={detail.loading ? "Loading post…" : undefined}
        error={detail.error ? socialError(detail.error, "We couldn't load this post.", "This post is unavailable.") : undefined} />
      {!!detail.error && <Button variant="secondary" onPress={() => { if (!kudos.busy) detail.retry(); }}>Try again</Button>}
    </div>
    {(post.visibility === "community" || post.viewerIsAuthor) && <div className="cs-row cs-tabs">
      {post.visibility === "community" && <>
        <button className="cs-feed-kudos" type="button" aria-pressed={post.viewerHasKudos}
          aria-disabled={kudosUnavailable || undefined} onClick={toggleKudos}>
          {post.kudosCount} kudos — {post.viewerHasKudos ? "given" : "not given"}
        </button>
        <button type="button" aria-expanded={expanded} aria-controls={commentsId} onClick={() => {
          setExpanded(!expanded);
          setVisited(true);
        }}>{post.commentCount} comments</button>
      </>}
      {post.viewerIsAuthor && <Button variant="ghost" onPress={() => { setDeleteError(""); setConfirm(true); }}>Delete post</Button>}
    </div>}
    <Feedback error={kudosError} status={kudosStatus} />
    {post.visibility === "community" && <div id={commentsId} hidden={!expanded}>
      {visited && <Comments postId={post.id} enabled={visited} isMinor={isMinor} onUnavailable={onUnavailable}
        onComment={() => onUpdate((current) => ({ ...current, commentCount: current.commentCount + 1 }))} />}
    </div>}
    {confirm && <Confirm title="Delete this post?" confirm="Delete post" busy={deletion.busy} busyLabel="Deleting post"
      onConfirm={deletePost} onClose={() => setConfirm(false)}>
      <Text>This removes your post from the feed.</Text>
      <Feedback error={deleteError} />
    </Confirm>}
  </div></Card>;
}

function SessionCard({ session, onOpen }: { session: ActivitySession; onOpen?: () => void }) {
  const minutes = (Date.parse(session.endsAt) - Date.parse(session.startsAt)) / 60_000;
  return <Panel>
    <Text variant="subheading"><time dateTime={session.startsAt}>{day(session.startsAt)}</time></Text>
    <Text>{time(session.startsAt)} – {day(session.endsAt) !== day(session.startsAt) && `${day(session.endsAt)} at `}{time(session.endsAt)}</Text>
    <Text>{minutes} {minutes === 1 ? "minute" : "minutes"}</Text>
    {session.distanceMeters !== null && <Text>Distance: {session.distanceMeters} meters</Text>}
    {session.caloriesBurned !== null && <Text>Calories burned: {session.caloriesBurned}</Text>}
    {onOpen && <div><Button variant="secondary" onPress={onOpen}>View session</Button></div>}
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
  const [sessionId, setSessionId] = useState<string | null>(null);
  const sessionDetail = useResource(() => api.session(sessionId ?? ""), sessionId);
  const sessionUnavailable = sessionDetail.error instanceof AuthError && sessionDetail.error.code === "SESSION_NOT_FOUND";
  const sessionOpener = useRef<HTMLElement | null>(null);
  const [editor, setEditor] = useState<"session" | "post" | null>(null);
  const [status, setStatus] = useState("");
  const feed = useFeedPages(api.feed, true);
  const sessions = useFeedPages(api.sessions, sessionsVisited);
  const feedTitle = useRef<HTMLDivElement>(null);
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
    setSessionId(null);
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

  return <div className="cs-feed cs-stack">
    <div ref={feedTitle} tabIndex={-1}><Text variant="display">Feed</Text></div>
    {isMinor && <Text>Your activity is private.</Text>}
    <div className="cs-feed-layout">
      <aside className="cs-stack cs-feed-tools" aria-label="Feed actions">
        <div className="cs-row cs-cta" ref={logShortcut}>
          <Button onPress={() => open("session")}>Log a session</Button>
          <Button variant="secondary" onPress={() => open("post")}>New post</Button>
        </div>
        {editor !== null && <div className="cs-feed-form">
          {editor === "session" ? <SessionLog onSaved={sessionSaved} onClose={() => closeEditor()} />
            : <NewPost isMinor={isMinor} onSaved={postSaved} onClose={() => closeEditor()} />}
        </div>}
      </aside>
      <div className="cs-stack cs-feed-main">
        <Feedback status={status} />
        <Tabs items={tabs} value={tab} onChange={selectTab} idPrefix={prefix} accessibilityLabel="Feed views" />
        <section role="tabpanel" id={`${prefix}-panel-activity`} aria-labelledby={`${prefix}-tab-activity`}
          hidden={tab !== "activity"} tabIndex={0}>
          <div className="cs-stack">
            <Text variant="heading">Activity posts</Text>
            {!feed.loading && !feed.failed && feed.items.length === 0 && <Panel>
              <EmptyState title="No posts yet." />
            </Panel>}
            {feed.items.length > 0 && <ul className="cs-list cs-stack">{feed.items.map((post, index) =>
              <li id={`${prefix}-post-${post.id}`} key={post.id} tabIndex={-1}>
                <PostCard post={post} isMinor={isMinor} onUpdate={(update) =>
                  feed.setItems((previous) => previous.map((item) => item.id === post.id ? update(item) : item))}
                onDeleted={() => {
                  feed.setItems((previous) => previous.filter(({ id }) => id !== post.id));
                  setStatus("Post deleted.");
                  const next = feed.items[index + 1] ?? feed.items[index - 1];
                  requestAnimationFrame(() => {
                    const target = next && document.getElementById(`${prefix}-post-${next.id}`);
                    (target || feedTitle.current)?.focus();
                  });
                }} />
              </li>)}</ul>}
            <Pager pages={feed} loading="Loading posts…" error="We couldn't load posts." />
          </div>
        </section>
        <section role="tabpanel" id={`${prefix}-panel-sessions`} aria-labelledby={`${prefix}-tab-sessions`}
          hidden={tab !== "sessions"} tabIndex={0}>
          {sessionId !== null && <div className="cs-stack">
            <StepTitle>Private session</StepTitle>
            <div><Button variant="secondary" onPress={() => {
              if (sessionUnavailable) sessions.setItems((previous) => previous.filter(({ id }) => id !== sessionId));
              setSessionId(null);
              requestAnimationFrame(() => {
                if (sessionOpener.current?.isConnected) sessionOpener.current.focus();
                else document.getElementById(`${prefix}-tab-sessions`)?.focus();
              });
            }}>Back to sessions</Button></div>
            {sessionDetail.data && <SessionCard session={sessionDetail.data} />}
            <Feedback loading={sessionDetail.loading ? "Loading session…" : undefined}
              error={sessionUnavailable
                ? "This session is unavailable." : sessionDetail.error ? "We couldn't load this session." : undefined} />
            {!!sessionDetail.error && !sessionUnavailable &&
              <div><Button variant="secondary" onPress={sessionDetail.retry}>Try again</Button></div>}
          </div>}
          <div hidden={sessionId !== null}><div className="cs-stack">
            <Text variant="heading">Session history</Text>
            {!sessions.loading && !sessions.failed && sessions.items.length === 0 && <Panel>
              <EmptyState title="No sessions yet." actionLabel="Log a session" onAction={() => open("session")} />
            </Panel>}
            {sessions.items.length > 0 && <ul className="cs-list cs-stack">{sessions.items.map((session) =>
              <li id={`${prefix}-session-${session.id}`} key={session.id} tabIndex={-1}><SessionCard session={session} onOpen={() => {
                sessionOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                setSessionId(session.id);
              }} /></li>)}</ul>}
            <Pager pages={sessions} loading="Loading sessions…" error="We couldn't load your sessions." />
          </div></div>
        </section>
      </div>
    </div>
  </div>;
}
