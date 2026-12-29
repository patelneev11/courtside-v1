import { createHmac, timingSafeEqual } from "node:crypto";

type PlaybackGrant = { clipId: string; userId: string; jobId: string; exp: number };

export function clipPlayback(origin: string, secret: string) {
  const signature = (payload: string) => createHmac("sha256", secret).update(`ai-coach-playback:${payload}`).digest("base64url");

  return {
    issue(clipId: string, userId: string, jobId: string) {
      const exp = Date.now() + 60_000;
      const payload = Buffer.from(JSON.stringify({ clipId, userId, jobId, exp })).toString("base64url");
      return {
        playbackUrl: `${origin}/api/v1/ai-coach/clips/${clipId}/playback?grant=${payload}.${signature(payload)}`,
        playbackExpiresAt: new Date(exp).toISOString(),
      };
    },
    verify(token: string | null, clipId: string): PlaybackGrant | undefined {
      const match = token && /^([\w-]{1,512})\.([\w-]{43})$/.exec(token);
      if (!match || !timingSafeEqual(Buffer.from(signature(match[1])), Buffer.from(match[2]))) return;
      try {
        const grant = JSON.parse(Buffer.from(match[1], "base64url").toString()) as Partial<PlaybackGrant> | null;
        if (grant?.clipId === clipId && typeof grant.userId === "string" && typeof grant.jobId === "string" &&
          typeof grant.exp === "number" && Number.isSafeInteger(grant.exp) && grant.exp > Date.now()) {
          return { clipId, userId: grant.userId, jobId: grant.jobId, exp: grant.exp };
        }
      } catch {
        return;
      }
    },
  };
}

export type IssueClipPlayback = ReturnType<typeof clipPlayback>["issue"];
