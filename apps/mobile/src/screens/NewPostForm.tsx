import { useRef, useState } from "react";
import { View, type TextInput } from "react-native";
import { Button, Card, Text } from "@courtside/ui/native";
import { spacing } from "@courtside/ui/tokens";
import { createFeedPost, type FeedPost, type FeedPostVisibility } from "../api/feed";
import { RouteHeading } from "./RouteHeading";
import { SocialForm, SocialPressable, SocialTextArea, WriteIssue } from "./SocialControls";
import { communityRestricted, errorCode, isCommunityRestricted, useSocialWrite, type SessionExpired } from "./social-request";

export function NewPostForm({ token, canShare, onRestricted, onSessionExpired, onBack, onPublished }: {
  token: string; canShare: boolean; onRestricted: () => void; onSessionExpired: SessionExpired;
  onBack: () => void; onPublished: (post: FeedPost) => void;
}) {
  const [text, setText] = useState("");
  const [visibility, setVisibility] = useState<FeedPostVisibility>("private");
  const [fieldError, setFieldError] = useState<string>();
  const field = useRef<TextInput>(null);
  const write = useSocialWrite(onSessionExpired);
  const currentVisibility = canShare ? visibility : "private";
  const body = { text: text.trim(), visibility: currentVisibility };
  const fingerprint = JSON.stringify(body);
  const blocked = write.blocked(fingerprint);

  function handleSubmit() {
    if (!body.text || Array.from(body.text).length > 2000) {
      setFieldError("Enter a post between 1 and 2,000 characters.");
      field.current?.focus();
      return;
    }
    void write.submit(fingerprint, async (key) => {
      onPublished(await createFeedPost(token, body, key));
    }, (cause) => {
      if (currentVisibility === "community" && isCommunityRestricted(cause)) {
        onRestricted();
        setVisibility("private");
      }
      if (errorCode(cause) === "VALIDATION_ERROR") {
        setFieldError("Check your post and try again.");
        requestAnimationFrame(() => field.current?.focus());
        return true;
      }
      return false;
    });
  }

  return (
    <SocialForm>
      <RouteHeading>New post</RouteHeading>
      <Button variant="ghost" disabled={write.busy} onPress={onBack}>Back to Feed</Button>
      <Card>
        <View style={{ gap: spacing.lg }}>
          <SocialTextArea inputRef={field} label="Post text" value={text} maxLength={2000} required
            disabled={write.busy} error={fieldError} onChangeText={(value) => { setText(value); setFieldError(undefined); write.clear(); }} />
          <View accessibilityRole="radiogroup" accessibilityLabel="Post visibility" style={{ gap: spacing.sm }}>
            <Text variant="label">Post visibility</Text>
            <SocialPressable checked={currentVisibility === "private"} disabled={write.busy}
              onPress={() => { setVisibility("private"); write.clear(); }}>Private</SocialPressable>
            {canShare && <SocialPressable checked={currentVisibility === "community"} disabled={write.busy}
              onPress={() => { setVisibility("community"); write.clear(); }}>Community</SocialPressable>}
          </View>
          {!canShare && write.issue?.message !== communityRestricted && <Text>{communityRestricted}</Text>}
          <Text>{currentVisibility === "private" ? "Only you can see this post." : "Eligible players can see this post in the community feed."}</Text>
          <WriteIssue issue={write.issue} blocked={blocked} onStartOver={write.startOver} />
          <Button loading={write.busy} disabled={write.limited || blocked} onPress={handleSubmit}>
            {write.busy ? "Publishing" : "Publish post"}
          </Button>
        </View>
      </Card>
    </SocialForm>
  );
}
