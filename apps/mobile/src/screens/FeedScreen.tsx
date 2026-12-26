import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { listFeed, type FeedPost } from "../api/feed";
import type { SafetyTarget } from "../api/safety";
import { FeedNavigationContext, type FeedNavigation } from "./AppShell";
import { FeedPostDetail, PostContent } from "./FeedPostDetail";
import { NewPostForm } from "./NewPostForm";
import { ReportModal, SafetyScreen } from "./SafetyScreen";
import { SessionsScreen } from "./SessionsScreen";
import { RouteHeading } from "./RouteHeading";
import { PageActions, SocialColumns, SocialLiveStatus, SocialLoading, SocialPressable, type SocialStatus } from "./SocialControls";
import { communityRestricted, useSocialPage } from "./social-request";

export type FeedRoute =
  | { name: "feed" | "new-post" | "safety" | "sessions" | "log-session" }
  | { name: "post" | "session"; id: string };

const feedRoot: FeedRoute = { name: "feed" };

export function FeedScreen({ token, isMinor, navigation: navigationOverride, initialRoute = feedRoot, onSessionExpired,
  safetyRevision = 0, onSafetyChanged }: {
  token: string; isMinor: boolean; navigation?: FeedNavigation; initialRoute?: FeedRoute; onSessionExpired: (route: FeedRoute) => void;
  safetyRevision?: number; onSafetyChanged?: () => void;
}) {
  const shellNavigation = useContext(FeedNavigationContext);
  const navigation = navigationOverride ?? shellNavigation;
  const [route, setRoute] = useState(initialRoute);
  const [restricted, setRestricted] = useState(false);
  const [status, setStatus] = useState<SocialStatus>();
  const [outcome, setOutcome] = useState("");
  const [blockedTarget, setBlockedTarget] = useState<SafetyTarget>();
  const [reportBlocked, setReportBlocked] = useState(false);
  const reportOpener = useRef<View>(null);
  const [openedSessions, setOpenedSessions] = useState(["sessions", "log-session", "session"].includes(initialRoute.name));
  const feedScroll = useRef(0);
  const scrollDestination = useRef<number | undefined>(undefined);
  const ownComments = useRef(new Set<string>());
  const canShare = !isMinor && !restricted;
  const showFeed = route.name === "feed";
  const showSessions = route.name === "sessions" || route.name === "log-session" || route.name === "session";
  const expire = () => onSessionExpired(route);
  const load = useCallback((cursor?: string) => listFeed(token, { cursor }), [token]);
  const announce = useCallback((message: string) => setStatus((previous) => ({ message, revision: (previous?.revision ?? 0) + 1 })), []);
  const feed = useSocialPage(load, expire, (count) => announce(`${count} more ${count === 1 ? "post" : "posts"} loaded.`),
    undefined, safetyRevision);

  useEffect(() => {
    const y = scrollDestination.current;
    if (y === undefined) return;
    if (navigation?.active === false) {
      scrollDestination.current = undefined;
      return;
    }
    const frame = requestAnimationFrame(() => {
      scrollDestination.current = undefined;
      navigation?.scrollTo(y);
    });
    return () => cancelAnimationFrame(frame);
  }, [route, navigation?.active, navigation?.scrollTo]);

  function go(next: FeedRoute, preserveFeedScroll = false) {
    if (showFeed && next.name !== "feed") {
      feedScroll.current = preserveFeedScroll ? navigation?.getScrollPosition() ?? 0 : 0;
      setBlockedTarget(undefined);
      setOutcome("");
    }
    scrollDestination.current = next.name === "feed" ? feedScroll.current : 0;
    setRoute(next);
  }

  function finish(message: string) {
    setOutcome(message);
    announce(message);
    go(feedRoot);
  }

  function replacePost(post: FeedPost) {
    feed.update((items) => items.map((row) => row.id === post.id ? post : row));
  }

  function removePost(id: string) {
    feed.update((items) => items.filter((post) => post.id !== id));
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <SocialLiveStatus status={status} />
      <View style={{ display: showFeed ? "flex" : "none", gap: spacing.lg }}>
        {showFeed && <RouteHeading>Feed</RouteHeading>}
        {!!outcome && <Text>{outcome}</Text>}
        {blockedTarget && (
          <SocialPressable controlRef={reportOpener} onPress={() => setReportBlocked(true)}>Report this item</SocialPressable>
        )}
        <SocialColumns aside={
          <View style={{ gap: spacing.sm }}>
            <Button onPress={() => go({ name: "new-post" })}>New post</Button>
            <Button variant="secondary" onPress={() => { setOpenedSessions(true); go({ name: "sessions" }); }}>Log a session</Button>
            <Button variant="secondary" onPress={() => go({ name: "safety" })}>Blocked players</Button>
          </View>
        }>
          <View style={{ gap: spacing.lg }}>
            <SocialLoading active={showFeed && navigation?.active !== false && !feed.page && feed.busy} message="Loading posts…" />
            {feed.page?.items.length === 0 && <Text>No posts yet.</Text>}
            {feed.page?.items.map((post) => (
              <Card key={post.id}>
                <View style={{ gap: spacing.md }}>
                  <PostContent post={post} focusTitle={feed.finalPageFocusId === post.id} />
                  <Button variant="ghost" accessibilityLabel={`View post by ${post.authorDisplayName}`}
                    onPress={() => go({ name: "post", id: post.id }, true)}>View post</Button>
                </View>
              </Card>
            ))}
            <PageActions {...feed} hasPage={!!feed.page} hasMore={!!feed.page?.nextCursor} loading="Loading posts…" />
          </View>
        </SocialColumns>
      </View>
      {blockedTarget && <ReportModal token={token} target={blockedTarget} open={reportBlocked}
        returnFocusRef={reportOpener} onClose={() => setReportBlocked(false)} onSessionExpired={expire} />}
      {route.name === "new-post" && (
        <NewPostForm token={token} canShare={canShare} onRestricted={() => setRestricted(true)} onSessionExpired={expire}
          onBack={() => go(feedRoot)} onPublished={(post) => {
            if (feed.page) feed.update((items) => [post, ...items.filter((row) => row.id !== post.id)]);
            else feed.reload();
            finish("Post published.");
          }} />
      )}
      {route.name === "post" && (
        <FeedPostDetail key={`${route.id}:${safetyRevision}`} token={token} id={route.id} canShare={canShare} restriction={restricted || isMinor ? communityRestricted : undefined}
          ownComments={ownComments.current} onRestricted={() => setRestricted(true)} onSessionExpired={expire} announce={announce}
          onBack={() => go(feedRoot)} onUpdated={replacePost} onUnavailable={() => removePost(route.id)}
          onDeleted={() => { removePost(route.id); finish("Post deleted."); }}
          onBlocked={(target) => {
            feedScroll.current = 0;
            feed.reload();
            onSafetyChanged?.();
            setBlockedTarget(target);
            finish("Player blocked.");
          }} />
      )}
      {openedSessions && (
        <View style={{ display: showSessions ? "flex" : "none" }}>
          <SessionsScreen token={token} route={route} go={go} announce={announce} onSessionExpired={expire} />
        </View>
      )}
      {route.name === "safety" && (
        <SafetyScreen token={token} announce={announce} onSessionExpired={expire} onBack={() => go(feedRoot)}
          key={safetyRevision} onChanged={() => { feed.reload(); onSafetyChanged?.(); }} />
      )}
    </View>
  );
}
