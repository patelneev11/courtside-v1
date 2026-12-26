import { useCallback, useRef, useState } from "react";
import { View, type TextInput } from "react-native";
import { Badge, Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import {
  addPostKudos, createPostComment, deleteFeedPost, getFeedPost, listPostComments, removePostKudos,
  type FeedComment, type FeedPost,
} from "../api/feed";
import { createSafetyBlock, type SafetyFeedCommentTarget, type SafetyTarget } from "../api/safety";
import { ConfirmSocialModal, ReportModal } from "./SafetyScreen";
import { RouteHeading } from "./RouteHeading";
import { PageActions, SocialColumns, SocialError, SocialLoading, SocialPageItemTitle, SocialPressable, SocialTextArea, WriteIssue, socialDate } from "./SocialControls";
import { errorCode, isCommunityRestricted, useSocialDetail, useSocialPage, useSocialWrite, type Announce, type SessionExpired } from "./social-request";

export function PostContent({ post, focusTitle }: { post: FeedPost; focusTitle?: boolean }) {
  return (
    <View style={{ gap: spacing.sm }}>
      <SocialPageItemTitle focus={focusTitle}>{post.authorDisplayName}</SocialPageItemTitle>
      <Text variant="caption">{socialDate(post.createdAt)}</Text>
      <View style={{ alignSelf: "flex-start" }}>
        <Badge variant={post.visibility === "community" ? "accent" : "neutral"}>
          {post.visibility === "community" ? "Community" : "Private"}
        </Badge>
      </View>
      <Text>{post.text}</Text>
      {post.visibility === "community" && <Text variant="caption">
        {`${post.kudosCount} kudos · ${post.commentCount} ${post.commentCount === 1 ? "comment" : "comments"}`}
      </Text>}
    </View>
  );
}

export function FeedPostDetail({ token, id, canShare, restriction, ownComments, onRestricted, onSessionExpired, announce,
  onBack, onUpdated, onUnavailable, onDeleted, onBlocked }: {
  token: string; id: string; canShare: boolean; restriction?: string; ownComments: Set<string>; onRestricted: () => void;
  onSessionExpired: SessionExpired; announce: Announce; onBack: () => void; onUpdated: (post: FeedPost) => void;
  onUnavailable: () => void; onDeleted: () => void; onBlocked: (target: SafetyTarget) => void;
}) {
  const [dialog, setDialog] = useState<"delete" | "block" | "report">();
  const [unavailable, setUnavailable] = useState(false);
  const deleteOpener = useRef<View>(null);
  const blockOpener = useRef<View>(null);
  const reportOpener = useRef<View>(null);
  const target: SafetyTarget = { kind: "feed_post", id };
  const load = useCallback(() => getFeedPost(token, id), [token, id]);
  const detail = useSocialDetail(load, onSessionExpired, hideUnavailable);
  const kudos = useSocialWrite(onSessionExpired);
  const post = detail.item;
  const hasKudos = !!post?.viewerHasKudos;
  const kudosFingerprint = `${id}:${hasKudos ? "remove" : "add"}`;
  const kudosBlocked = kudos.blocked(kudosFingerprint);
  const close = () => setDialog(undefined);

  function hideUnavailable(cause: unknown) {
    if (errorCode(cause) !== "POST_NOT_FOUND") return false;
    setUnavailable(true);
    setDialog(undefined);
    onUnavailable();
    return true;
  }

  function toggleKudos() {
    if (!post || detail.busy || (!hasKudos && !canShare)) return;
    void kudos.submit(kudosFingerprint, async (key) => {
      await (hasKudos ? removePostKudos : addPostKudos)(token, id, key);
      detail.refresh(true);
      announce(hasKudos ? "Kudos removed." : "Kudos added.");
    }, (cause) => {
      if (!hasKudos && isCommunityRestricted(cause)) onRestricted();
      return hideUnavailable(cause);
    });
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <RouteHeading>Post details</RouteHeading>
      <Button variant="ghost" onPress={() => { if (post && !unavailable) onUpdated(post); onBack(); }}>Back to Feed</Button>
      {unavailable ? <SocialError issue={{ message: "This post is unavailable." }} /> : (
        <>
          {detail.issue && <SocialError issue={detail.issue} />}
          {detail.issue && <Button variant="secondary" disabled={detail.limited} onPress={() => detail.refresh(!!post)}>Try again</Button>}
          <SocialLoading active={!post && detail.busy} message="Loading post…" />
          {post && (
            <SocialColumns aside={
              <Card>
                <View style={{ gap: spacing.md }}>
                  <PostContent post={post} />
                  {post.visibility === "community" && (
                    <>
                      {(canShare || hasKudos) && <SocialPressable selected={hasKudos}
                        disabled={kudos.busy || kudos.limited || kudosBlocked || detail.busy || !!detail.issue}
                        onPress={toggleKudos}>{kudos.busy || detail.busy ? "Updating kudos" : hasKudos ? "Remove kudos" : "Give kudos"}</SocialPressable>}
                      <WriteIssue issue={kudos.issue} blocked={kudosBlocked} onStartOver={kudos.startOver} />
                      {restriction && !kudos.issue && <Text>{restriction}</Text>}
                    </>
                  )}
                  {post.viewerIsAuthor ? (
                    <SocialPressable controlRef={deleteOpener} onPress={() => setDialog("delete")}>Delete post</SocialPressable>
                  ) : (
                    <>
                      <SocialPressable controlRef={blockOpener} onPress={() => setDialog("block")}>Block player</SocialPressable>
                      <SocialPressable controlRef={reportOpener} onPress={() => setDialog("report")}>Report</SocialPressable>
                    </>
                  )}
                </View>
              </Card>
            }>
              {post.visibility === "community" && <PostComments token={token} postId={id} canShare={canShare} ownComments={ownComments}
                onRestricted={onRestricted} onSessionExpired={onSessionExpired} announce={announce}
                onUpdated={() => detail.refresh(true)} onUnavailable={hideUnavailable} />}
            </SocialColumns>
          )}
        </>
      )}
      {post && !unavailable && (post.viewerIsAuthor ? (
        <ConfirmSocialModal open={dialog === "delete"} title="Delete post" confirmLabel="Delete post" busyLabel="Deleting"
          description="Delete this post and its kudos and comments? This can't be undone."
          onClose={close} returnFocusRef={deleteOpener} onSessionExpired={onSessionExpired} fingerprint={id}
          action={async (key) => { await deleteFeedPost(token, id, key); onDeleted(); }} onFailure={hideUnavailable} />
      ) : (
        <>
          <ConfirmSocialModal open={dialog === "block"} title="Block player" confirmLabel="Block player" busyLabel="Blocking"
            description="You won't see this player's posts or comments. They won't be notified."
            onClose={close} returnFocusRef={blockOpener} onSessionExpired={onSessionExpired} fingerprint={id}
            action={async (key) => { await createSafetyBlock(token, target, key); onBlocked(target); }} />
          <ReportModal token={token} target={target} open={dialog === "report"} onClose={close}
            returnFocusRef={reportOpener} onSessionExpired={onSessionExpired} />
        </>
      ))}
    </View>
  );
}

function PostComments({ token, postId, canShare, ownComments, onRestricted, onSessionExpired, announce, onUpdated, onUnavailable }: {
  token: string; postId: string; canShare: boolean; ownComments: Set<string>; onRestricted: () => void;
  onSessionExpired: SessionExpired; announce: Announce; onUpdated: () => void; onUnavailable: (cause: unknown) => boolean;
}) {
  const [text, setText] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [newComments, setNewComments] = useState<FeedComment[]>([]);
  const [report, setReport] = useState<{ target: SafetyFeedCommentTarget; open: boolean }>();
  const reportOpeners = useRef(new Map<string, View>());
  const reportOpener = useRef<View | null>(null);
  const field = useRef<TextInput>(null);
  const load = useCallback((cursor?: string) => listPostComments(token, postId, { cursor }), [token, postId]);
  const comments = useSocialPage(load, onSessionExpired,
    (count) => announce(`${count} more ${count === 1 ? "comment" : "comments"} loaded.`), onUnavailable);
  const write = useSocialWrite(onSessionExpired);
  const fingerprint = JSON.stringify({ postId, text: text.trim() });
  const blocked = write.blocked(fingerprint);
  const fetched = comments.page?.items ?? [];
  const fetchedIds = new Set(fetched.map(({ id }) => id));
  const rows = [...fetched, ...newComments.filter(({ id }) => !fetchedIds.has(id))];

  function sendComment() {
    if (!canShare) return;
    const value = text.trim();
    if (!value || Array.from(value).length > 1000) {
      setFieldError("Enter a comment between 1 and 1,000 characters.");
      field.current?.focus();
      return;
    }
    void write.submit(fingerprint, async (key) => {
      const comment = await createPostComment(token, postId, { text: value }, key);
      ownComments.add(comment.id);
      setNewComments((current) => [...current, comment]);
      setText("");
      onUpdated();
      announce("Comment posted.");
    }, (cause) => {
      if (isCommunityRestricted(cause)) onRestricted();
      if (errorCode(cause) === "VALIDATION_ERROR") {
        setFieldError("Check your comment and try again.");
        requestAnimationFrame(() => field.current?.focus());
        return true;
      }
      return onUnavailable(cause);
    });
  }

  return (
    <View style={{ gap: spacing.lg }}>
      <Text variant="heading">Comments</Text>
      <SocialLoading active={!comments.page && comments.busy} message="Loading comments…" />
      {comments.page && !rows.length && <Text>No comments yet.</Text>}
      {rows.map((comment) => (
        <Card key={comment.id}>
          <View style={{ gap: spacing.sm }}>
            <SocialPageItemTitle focus={comments.finalPageFocusId === comment.id}>{comment.authorDisplayName}</SocialPageItemTitle>
            <Text variant="caption">{socialDate(comment.createdAt)}</Text>
            <Text>{comment.text}</Text>
            {!ownComments.has(comment.id) && <SocialPressable
              label={`Report comment by ${comment.authorDisplayName}`}
              controlRef={(view) => { if (view) reportOpeners.current.set(comment.id, view); else reportOpeners.current.delete(comment.id); }}
              onPress={() => {
                reportOpener.current = reportOpeners.current.get(comment.id) ?? null;
                setReport({ target: { kind: "feed_comment", id: comment.id }, open: true });
              }}>Report</SocialPressable>}
          </View>
        </Card>
      ))}
      <PageActions {...comments} hasPage={!!comments.page} hasMore={!!comments.page?.nextCursor} loading="Loading comments…" />
      {(canShare || !!text) && (
        <Card>
          <View style={{ gap: spacing.md }}>
            <SocialTextArea inputRef={field} label="Comment" value={text} maxLength={1000} required error={fieldError}
              disabled={write.busy} onChangeText={(value) => { setText(value); setFieldError(undefined); write.clear(); }} />
            <WriteIssue issue={write.issue} blocked={blocked} onStartOver={write.startOver} />
            {canShare && <Button loading={write.busy} disabled={write.limited || blocked} onPress={sendComment}>
              {write.busy ? "Posting comment" : "Post comment"}
            </Button>}
          </View>
        </Card>
      )}
      {report && <ReportModal key={report.target.id} token={token} target={report.target} open={report.open}
        returnFocusRef={reportOpener} onClose={() => setReport({ ...report, open: false })} onSessionExpired={onSessionExpired} />}
    </View>
  );
}
