import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiCoachScreen } from "../screens/AiCoachScreen";
import { ClipVideo as NativeClipVideo } from "../screens/ClipVideo.native";
import { silhouette, validHud } from "../screens/clip-hud";
import { ClipHudView } from "../screens/ClipHudView";
import { pickClip } from "../screens/clip-picker";
import { clipPolicy } from "../screens/clip-policy";
import { apiError } from "./auth-fixtures";

vi.mock("react-native", async (original) => ({ ...await original<typeof import("react-native")>(), findNodeHandle: () => null }));
vi.mock("../screens/clip-picker", () => ({ pickClip: vi.fn() }));
vi.mock("expo-secure-store", () => ({ getItemAsync: vi.fn(), setItemAsync: vi.fn() }));
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({}),
  requireNativeView: () => ({ playing, seek, onPlaybackError }: {
    playing: boolean; seek: { positionMs: number }; onPlaybackError: () => void;
  }) => <button onClick={onPlaybackError}>{playing ? "Playing" : "Paused"} at {seek.positionMs} ms</button>,
}));

type Reply = Response | (() => Response | Promise<Response>);
let routes: Record<string, Reply[]>;
import { mp4, reader } from "./clip-fixtures";
const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
  const route = `${init?.method ?? "GET"} ${String(input).replace(/^.*\/api\/v1/, "")}`;
  const queue = routes[route];
  const reply = queue?.length === 1 ? queue[0] : queue?.shift();
  if (!reply) throw new Error(`unexpected ${route}`);
  return typeof reply === "function" ? reply() : reply.clone();
});

class FakeUpload {
  static sent: FakeUpload[] = [];
  upload: { onprogress?: (event: object) => void } = {};
  status = 0;
  withCredentials = true;
  headers: Record<string, string> = {};
  method = "";
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  open(method: string) { this.method = method; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send() { FakeUpload.sent.push(this); }
  abort() { this.onabort?.(); }
  finish(status = 200) { this.status = status; this.onload?.(); }
}

const grant = (minutes = 10) => () => Response.json({
  id: "upload-1", uploadUrl: "https://storage.example/private?signature=x", contentType: "video/mp4",
  expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
}, { status: 201 });
const jobBody = (status: string, failureCode: string | null = null) => () => Response.json({
  id: "job-1", uploadId: "upload-1", status, failureCode, admittedAt: new Date().toISOString(),
  deadlineAt: new Date(Date.now() + 120_000).toISOString(), finishedAt: null,
});
const points = [
  ["left_shoulder", 0.4, 0.3], ["right_shoulder", 0.6, 0.3], ["left_hip", 0.45, 0.6], ["right_hip", 0.55, 0.6],
].map(([landmark, x, y]) => ({ landmark: landmark as string, x: x as number, y: y as number }));
const feedback = {
  jobId: "job-1", summary: "Solid preparation.", recommendations: ["Turn earlier."],
  playbackUrl: "https://media.example/clip", playbackExpiresAt: new Date(Date.now() + 600_000).toISOString(),
  hud: {
    durationMs: 1000,
    frames: [
      { offsetMs: 0, points, angles: [{ joint: "right_elbow", degrees: 92.4 }], racketHeadSpeedMps: null },
      { offsetMs: 500, points, angles: [], racketHeadSpeedMps: 31.25 },
    ],
    markers: [{ offsetMs: 500, phase: "contact" }],
  },
};
const accepted = () => Response.json({ jobId: "job-1" }, { status: 202 });
const empty = () => new Response(null, { status: 204 });
const noticeUrl = "https://notices.example/ai-coach.json";
const initialNotice = { version: "v1", text: "First approved consent notice." };

const calls = (method: string, path: string) => fetchMock.mock.calls.filter(([url, init]) =>
  String(url).endsWith(`/api/v1${path}`) && (init?.method ?? "GET") === method);
const keys = (method: string, path: string) => calls(method, path).map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const view = (props: Partial<Parameters<typeof AiCoachScreen>[0]> = {}) =>
  render(<AiCoachScreen token="token" userId="user-1" isMinor={false} onSeePlans={() => {}} {...props} />);

async function consent() {
  await screen.findByRole("checkbox", { name: "I consent to video processing" });
  fireEvent.click(screen.getByRole("checkbox", { name: "I consent to video processing" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "I consent to health data processing" }));
  click("Give consent");
  await screen.findByText("Consent saved.");
  // RN-web applies a re-enabled button's press handler in an effect.
  await act(async () => {});
}
async function choose() {
  click("Choose a clip");
  await screen.findByText("Selected: serve.mp4 (2 MB)");
}
async function startUpload() {
  await consent();
  await choose();
  click("Upload clip");
  await waitFor(() => expect(FakeUpload.sent).toHaveLength(1));
}

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_AI_COACH_CLIP_CONTENT_TYPES", "video/mp4,video/quicktime");
  vi.stubEnv("EXPO_PUBLIC_AI_COACH_MAX_CLIP_BYTES", "5000000");
  vi.stubEnv("EXPO_PUBLIC_AI_COACH_MAX_CLIP_DURATION_MS", "15000");
  vi.stubEnv("EXPO_PUBLIC_AI_COACH_CONSENT_NOTICE_URL", noticeUrl);
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  vi.mocked(pickClip).mockResolvedValue({ name: "serve.mp4", size: 2_000_000, type: "video/mp4", body: "bytes", read: reader(mp4(4000)) });
  FakeUpload.sent = [];
  routes = {
    [`GET ${noticeUrl}`]: [Response.json(initialNotice)],
    "PUT /ai-coach/consent": [empty],
    "DELETE /ai-coach/consent": [empty],
    "POST /ai-coach/clips/uploads": [grant()],
    "POST /ai-coach/jobs": [accepted],
    "GET /ai-coach/jobs/job-1": [jobBody("succeeded")],
    "GET /ai-coach/jobs/job-1/feedback": [Response.json(feedback)],
    "DELETE /ai-coach/jobs/job-1": [empty],
    "DELETE /ai-coach/clips/upload-1": [empty],
  };
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  fetchMock.mockClear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("AI Coach consent and upload", () => {
  it.each([
    ["a file that isn't a video", { read: reader(new TextEncoder().encode("MZ, not a video at all")) }],
    ["a clip over the duration cap", { read: reader(mp4(15_001)) }],
  ])("never uploads %s", async (_, change) => {
    vi.mocked(pickClip).mockResolvedValue({ name: "serve.mp4", size: 2_000_000, type: "video/mp4", body: "bytes", ...change });
    const discard = vi.fn(async () => undefined);
    vi.mocked(pickClip).mockResolvedValue({ ...(await vi.mocked(pickClip)([], 0))!, discard });
    view();
    await consent();
    click("Choose a clip");
    await screen.findByText("Selected: serve.mp4 (2 MB)");
    expect(discard).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Upload clip" })).toBeNull();
    expect(FakeUpload.sent).toHaveLength(0);
  });

  it("shows the Jarvis empty state only until a video is uploaded", async () => {
    view();
    await screen.findByRole("heading", { name: "Analyze your swing" });
    await startUpload();
    FakeUpload.sent[0].finish();
    await screen.findByText("Analysis ready");
    expect(screen.queryByRole("heading", { name: "Analyze your swing" })).toBeNull();
  });

  it("waits for the approved notice and uses its displayed version on the first grant", async () => {
    let resolveNotice!: (response: Response) => void;
    routes[`GET ${noticeUrl}`] = [() => new Promise((resolve) => { resolveNotice = resolve; })];
    view();
    await screen.findByText("Loading consent notice…");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Give consent" })).toBeNull();
    expect(calls("PUT", "/ai-coach/consent")).toHaveLength(0);
    await waitFor(() => expect(resolveNotice).toBeDefined());
    resolveNotice(Response.json({ version: "approved-v4", text: "Approved notice from the server." }));
    await screen.findByText("Approved notice from the server.");
    expect(screen.getByText("Notice version approved-v4")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(noticeUrl, expect.objectContaining({ credentials: "omit", cache: "no-store" }));
    await consent();
    expect(JSON.parse(String(calls("PUT", "/ai-coach/consent")[0][1]?.body)).policyVersion).toBe("approved-v4");
  });

  it("blocks first grant on an incomplete notice and loads a complete notice on retry", async () => {
    routes[`GET ${noticeUrl}`] = [Response.json({ version: "v1" }), Response.json(initialNotice)];
    view();
    await screen.findByText(/The approved consent notice isn't available yet/);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Give consent" })).toBeNull();
    click("Reload consent notice");
    await screen.findByText(initialNotice.text);
    await consent();
  });

  it("needs both unchecked consent choices before a clip can be chosen", async () => {
    view();
    await screen.findByRole("heading", { name: "Analyze a clip" });
    const video = await screen.findByRole("checkbox", { name: "I consent to video processing" });
    expect(video.getAttribute("aria-checked")).toBe("false");
    expect(button("Choose a clip").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(video);
    expect(video.getAttribute("aria-checked")).toBe("true");
    expect(button("Give consent").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Accepted formats: mp4, quicktime. Up to 5 MB and 15 seconds.")).toBeTruthy();
  });

  it("asks again with cleared choices when the notice version is stale", async () => {
    routes[`GET ${noticeUrl}`] = [Response.json(initialNotice), Response.json({ version: "v2", text: "Current approved consent notice." })];
    routes["PUT /ai-coach/consent"] = [apiError("CONSENT_VERSION_MISMATCH", 409), empty];
    view();
    const video = await screen.findByRole("checkbox", { name: "I consent to video processing" });
    fireEvent.click(video);
    fireEvent.click(screen.getByRole("checkbox", { name: "I consent to health data processing" }));
    click("Give consent");
    await screen.findByText("The consent notice changed. Read it again and choose.", { exact: false });
    await screen.findByText("Current approved consent notice.");
    expect(screen.getByRole("checkbox", { name: "I consent to video processing" }).getAttribute("aria-checked")).toBe("false");
    expect(button("Give consent").getAttribute("aria-disabled")).toBe("true");
    await consent();
    expect(calls("PUT", "/ai-coach/consent").map(([, init]) => JSON.parse(String(init?.body)).policyVersion)).toEqual(["v1", "v2"]);
  });

  it("does not resubmit the stale version when the current notice is unavailable", async () => {
    routes["PUT /ai-coach/consent"] = [apiError("CONSENT_VERSION_MISMATCH", 409)];
    view();
    fireEvent.click(await screen.findByRole("checkbox", { name: "I consent to video processing" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "I consent to health data processing" }));
    click("Give consent");
    await screen.findByText(/The approved consent notice isn't available yet/);
    click("Reload consent notice");
    await screen.findByText(/The approved consent notice isn't available yet/);
    expect(screen.queryByRole("button", { name: "Give consent" })).toBeNull();
    expect(calls("PUT", "/ai-coach/consent")).toHaveLength(1);
  });

  it("uploads directly without credentials, shows progress, then analysis and feedback", async () => {
    view();
    await startUpload();
    const sent = FakeUpload.sent[0];
    expect([sent.method, sent.withCredentials, sent.headers]).toEqual(["PUT", false, { "Content-Type": "video/mp4" }]);
    sent.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 });
    expect((await screen.findByRole("progressbar", { name: "Upload progress: 25%" })).getAttribute("aria-valuenow")).toBe("25");
    sent.finish();
    await screen.findByText("Analysis ready");
    expect(screen.getByRole("heading", { name: "Clip analysis" })).toBeTruthy();
    expect(sessionStorage.getItem("courtside.clip.user-1")).not.toContain("https:");

    click("View feedback");
    await screen.findByText("1. Turn earlier.");
    const video = screen.getByLabelText("Your analyzed clip") as HTMLVideoElement;
    expect(video.autoplay).toBe(false);
    expect(screen.getByRole("img", { name: /Filled athletic silhouette/ })).toBeTruthy();
    expect(screen.getByText("92°")).toBeTruthy();
    expect(screen.getByText("Not measured")).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Frame position" }).getAttribute("aria-valuetext")).toBe("Frame 1 of 2, 0.00 s");
    click("Contact at 0.50 s");
    expect(screen.getByText("31.3 m/s")).toBeTruthy();
    expect(screen.getByText("Phase: Contact")).toBeTruthy();
    click("Previous frame");
    expect(screen.getByText("Frame 1 of 2, 0.00 s")).toBeTruthy();

    click("Withdraw consent");
    fireEvent.click(screen.getAllByRole("button", { name: "Withdraw consent" }).at(-1)!);
    await screen.findByText("Consent withdrawn.");
    expect(screen.queryByText("1. Turn earlier.")).toBeNull();
    expect(screen.queryByRole("button", { name: "View feedback" })).toBeNull();
    expect(button("Delete clip")).toBeTruthy();
    expect(button("Delete analysis")).toBeTruthy();
  });

  it("reuses a valid grant after a failed transfer", async () => {
    view();
    await startUpload();
    FakeUpload.sent[0].finish(500);
    await screen.findByText("The upload didn't finish. Your clip is still selected. Try again.");
    click("Try again");
    await waitFor(() => expect(FakeUpload.sent).toHaveLength(2));
    expect(calls("POST", "/ai-coach/clips/uploads")).toHaveLength(1);
  });

  it("requests a new grant with a new key once the grant expires", async () => {
    routes["POST /ai-coach/clips/uploads"] = [grant(-1)];
    view();
    await startUpload();
    FakeUpload.sent[0].finish(403);
    await screen.findByText("The upload expired. Try again to get a new one.");
    click("Try again");
    await waitFor(() => expect(FakeUpload.sent).toHaveLength(2));
    const [first, second] = keys("POST", "/ai-coach/clips/uploads");
    expect(second).not.toBe(first);
  });

  it("gets a fresh grant and keys after admission finds consent was revoked", async () => {
    routes["POST /ai-coach/jobs"] = [apiError("CONSENT_REQUIRED", 403), accepted];
    view();
    await startUpload();
    act(() => FakeUpload.sent[0].finish());
    await consent();
    click("Upload clip");
    await waitFor(() => expect(FakeUpload.sent).toHaveLength(2));
    act(() => FakeUpload.sent[1].finish());
    await waitFor(() => expect(calls("POST", "/ai-coach/jobs")).toHaveLength(2));
    expect(new Set(keys("POST", "/ai-coach/clips/uploads")).size).toBe(2);
    expect(new Set(keys("POST", "/ai-coach/jobs")).size).toBe(2);
  });

  it("cancels the local transfer without deleting or admitting the clip", async () => {
    view();
    await startUpload();
    click("Cancel upload");
    await screen.findByText("Upload canceled. This doesn't delete the clip.");
    expect(calls("POST", "/ai-coach/jobs")).toHaveLength(0);
    expect(calls("DELETE", "/ai-coach/clips/upload-1")).toHaveLength(0);
    expect(button("Upload clip")).toBeTruthy();
  });

  it.each([
    ["RATE_LIMITED", 429, "Too many requests. Try again later."],
    ["AI_COACH_QUOTA_EXHAUSTED", 429, "You've used this month's analyses."],
    ["AI_COACH_USER_SPEND_CAP", 429, "Analysis has reached your account's monthly limit."],
    ["AI_COACH_CAPACITY_UNAVAILABLE", 503, "Analysis is temporarily unavailable."],
  ])("honors Retry-After for %s and keeps the same submission", async (code, status, copy) => {
    routes["POST /ai-coach/jobs"] = [() => new Response(JSON.stringify({ error: { code, message: "raw server text" } }),
      { status, headers: { "Retry-After": "3600", "Content-Type": "application/json" } })];
    view();
    await startUpload();
    FakeUpload.sent[0].finish();
    await screen.findByText(copy);
    expect(screen.queryByText("raw server text")).toBeNull();
    expect(screen.getByText(/You can try again after/)).toBeTruthy();
    expect(button("Start analysis").getAttribute("aria-disabled")).toBe("true");
  });

  it("recovers a lost admission response with the same key and without a second transfer", async () => {
    routes["POST /ai-coach/jobs"] = [() => { throw new TypeError("offline"); }, accepted];
    view();
    await startUpload();
    FakeUpload.sent[0].finish();
    await screen.findByText("You're offline. Check your connection and try again.");
    click("Start analysis");
    await screen.findByText("Analysis ready");
    const [first, second] = keys("POST", "/ai-coach/jobs");
    expect(second).toBe(first);
    expect(FakeUpload.sent).toHaveLength(1);
  });

  it("replays an admission with the same key after closing before the response", async () => {
    routes["POST /ai-coach/jobs"] = [() => new Promise<never>(() => {}) as unknown as Response, accepted];
    view();
    await startUpload();
    act(() => FakeUpload.sent[0].finish());
    await waitFor(() => expect(calls("POST", "/ai-coach/jobs")).toHaveLength(1));
    cleanup();
    view();
    await consent();
    click("Start analysis");
    await screen.findByText("Analysis ready");
    const [first, second] = keys("POST", "/ai-coach/jobs");
    expect(second).toBe(first);
    expect(FakeUpload.sent).toHaveLength(1);
  });

  it.each([
    ["CLIP_INVALID", 422, "This clip doesn't meet the analysis requirements."],
    ["CLIP_UPLOAD_CONSUMED", 409, "This upload was already used."],
    ["CLIP_UPLOAD_NOT_FOUND", 404, "This clip is unavailable."],
    ["CLIP_UPLOAD_EXPIRED", 409, "The upload expired."],
    ["CLIP_UPLOAD_INCOMPLETE", 409, "The upload isn't complete."],
  ])("explains %s", async (code, status, copy) => {
    routes["POST /ai-coach/jobs"] = [apiError(code as string, status as number)];
    view();
    await startUpload();
    FakeUpload.sent[0].finish();
    await screen.findByText(copy as string, { exact: false });
  });

  it("locks upload, not deletion, without an entitlement", async () => {
    routes["POST /ai-coach/clips/uploads"] = [apiError("ENTITLEMENT_REQUIRED", 403)];
    sessionStorage.setItem("courtside.clip.user-1", JSON.stringify({ uploadId: "upload-1" }));
    const onSeePlans = vi.fn();
    view({ onSeePlans });
    await consent();
    await choose();
    click("Upload clip");
    await screen.findByText("Plan required");
    await act(async () => {});
    click("View current plan");
    expect(onSeePlans).toHaveBeenCalled();
    expect(button("Delete clip")).toBeTruthy();
    expect(button("Withdraw consent")).toBeTruthy();
  });

  it("replaces an incomplete upload after recovering a saved admission attempt", async () => {
    sessionStorage.setItem("courtside.clip.user-1", JSON.stringify({ uploadId: "incomplete", jobKey: "saved-key" }));
    routes["POST /ai-coach/jobs"] = [apiError("CLIP_UPLOAD_INCOMPLETE", 409), accepted];
    view();
    await consent();
    click("Start analysis");
    await screen.findByText("The upload isn't complete.", { exact: false });
    expect(screen.queryByRole("button", { name: "Start analysis" })).toBeNull();
    expect(button("Delete clip")).toBeTruthy();
    await choose();
    click("Upload clip");
    await waitFor(() => expect(FakeUpload.sent).toHaveLength(1));
    FakeUpload.sent[0].finish();
    await screen.findByText("Analysis ready");
    const [first, second] = calls("POST", "/ai-coach/jobs");
    expect(JSON.parse(String(first[1]?.body))).toEqual({ uploadId: "incomplete" });
    expect(JSON.parse(String(second[1]?.body))).toEqual({ uploadId: "upload-1" });
    expect(keys("POST", "/ai-coach/jobs")[1]).not.toBe("saved-key");
  });

  it("does not offer consent or upload to a minor", async () => {
    view({ isMinor: true });
    await screen.findByText("Clip analysis is available only to adults.");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose a clip" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps deletion available when limits are not configured", async () => {
    vi.stubEnv("EXPO_PUBLIC_AI_COACH_CLIP_CONTENT_TYPES", "");
    sessionStorage.setItem("courtside.clip.user-1", JSON.stringify({ uploadId: "upload-1" }));
    view();
    await screen.findByText(/Upload limits haven't been configured/);
    expect(clipPolicy()).toBeNull();
    click("Delete clip");
    fireEvent.click(screen.getAllByRole("button", { name: "Delete clip" }).at(-1)!);
    await screen.findByText("Clip deleted.");
    expect(screen.queryByRole("button", { name: "Delete clip" })).toBeNull();
  });
});

describe("AI Coach job status", () => {
  beforeEach(() => sessionStorage.setItem("courtside.clip.user-1", JSON.stringify({ uploadId: "upload-1", jobId: "job-1" })));

  it.each([
    ["queued", null, "Waiting to analyze"],
    ["running", null, "Analyzing your clip"],
    ["failed", "ANALYSIS_FAILED", "We couldn't analyze this clip."],
    ["expired", "DEADLINE_EXCEEDED", "Analysis took too long."],
    ["failed", "CONSENT_REVOKED", "Consent was withdrawn."],
  ])("shows %s %s without a percentage", async (status, failureCode, copy) => {
    routes["GET /ai-coach/jobs/job-1"] = [jobBody(status as string, failureCode)];
    view();
    await screen.findByText(copy as string);
    expect(document.body.textContent).not.toContain("%");
  });

  it("warns against uploading again when a status check fails", async () => {
    routes["GET /ai-coach/jobs/job-1"] = [apiError("REQUEST_FAILED", 500), jobBody("succeeded")];
    view();
    await screen.findByText("We couldn't check your analysis. Don't upload again.");
    click("Check status");
    await screen.findByText("Analysis ready");
  });

  it("checks status before retrying unavailable feedback", async () => {
    routes["GET /ai-coach/jobs/job-1"] = [jobBody("succeeded"), jobBody("queued")];
    routes["GET /ai-coach/jobs/job-1/feedback"] = [apiError("AI_COACH_FEEDBACK_UNAVAILABLE", 409)];
    view();
    fireEvent.click(await screen.findByRole("button", { name: "View feedback" }));
    await screen.findByText("Feedback isn't available. Check the analysis status.", { exact: false });
    expect(screen.queryByText(feedback.summary)).toBeNull();
    click("Check status");
    await screen.findByText("Waiting to analyze");
    expect(calls("GET", "/ai-coach/jobs/job-1")).toHaveLength(2);
    expect(calls("GET", "/ai-coach/jobs/job-1/feedback")).toHaveLength(1);
  });

  it.each([
    ["AGE_INELIGIBLE", "Clip analysis requires age screening."],
    ["MINOR_AI_COACH_RESTRICTED", "Clip analysis is available only to adults."],
  ])("stops on %s during status and feedback, keeping deletion", async (code, copy) => {
    for (const path of ["GET /ai-coach/jobs/job-1", "GET /ai-coach/jobs/job-1/feedback"]) {
      cleanup();
      routes["GET /ai-coach/jobs/job-1"] = [jobBody("succeeded")];
      routes[path] = [apiError(code, 403)];
      view();
      if (path.endsWith("feedback")) fireEvent.click(await screen.findByRole("button", { name: "View feedback" }));
      await screen.findByText(copy);
      expect(screen.queryByRole("button", { name: /Check status|Try again|View feedback/ })).toBeNull();
      expect(button("Delete clip")).toBeTruthy();
      expect(button("Delete analysis")).toBeTruthy();
    }
  });

  it("deletes the analysis but keeps the source clip deletable", async () => {
    view();
    await screen.findByText("Analysis ready");
    click("Delete analysis");
    fireEvent.click(screen.getAllByRole("button", { name: "Delete analysis" }).at(-1)!);
    await screen.findByText("Analysis deleted.");
    expect(button("Delete clip")).toBeTruthy();
  });

  it("keeps the last analysis until a replacement clip is chosen", async () => {
    sessionStorage.setItem("courtside.clip.user-1", JSON.stringify({ uploadId: "upload-1", jobId: "job-1" }));
    view();
    await screen.findByText("Analysis ready");
    click("Analyze another clip");
    await consent();
    vi.mocked(pickClip).mockResolvedValueOnce(undefined);
    click("Choose a clip");
    await act(async () => {});
    expect(sessionStorage.getItem("courtside.clip.user-1")).toContain("job-1");
    expect(button("View feedback")).toBeTruthy();
    expect(button("Delete analysis")).toBeTruthy();
    await choose();
    expect(sessionStorage.getItem("courtside.clip.user-1")).toContain("job-1");
    expect(screen.queryByRole("button", { name: "View feedback" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Delete analysis \(earlier clip 1,/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Delete clip \(earlier clip 1,/ })).toBeTruthy();
  });

  it("keeps earlier clips and analyses deletable after opening another analysis and remounting", async () => {
    const current = view();
    await screen.findByText("Analysis ready");
    click("Analyze another clip");
    routes["POST /ai-coach/clips/uploads"] = [() => Response.json({
      id: "upload-2", uploadUrl: "https://storage.example/replacement", contentType: "video/mp4",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }, { status: 201 })];
    routes["POST /ai-coach/jobs"] = [Response.json({ jobId: "job-2" }, { status: 202 })];
    routes["GET /ai-coach/jobs/job-2"] = [Response.json({
      id: "job-2", uploadId: "upload-2", status: "succeeded", failureCode: null,
      admittedAt: new Date().toISOString(), deadlineAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    })];
    await startUpload();
    FakeUpload.sent[0].finish();
    await screen.findByText("Analysis ready");
    current.unmount();
    view();
    await screen.findByText("Analysis ready");
    fireEvent.click(screen.getByRole("button", { name: /^Delete analysis \(earlier clip 1,/ }));
    fireEvent.click(screen.getAllByRole("button", { name: "Delete analysis" }).at(-1)!);
    await screen.findByText("Analysis deleted.");
    expect(calls("DELETE", "/ai-coach/jobs/job-1")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /^Delete clip \(earlier clip 1,/ }));
    fireEvent.click(screen.getAllByRole("button", { name: "Delete clip" }).at(-1)!);
    await screen.findByText("Clip deleted.");
    expect(calls("DELETE", "/ai-coach/clips/upload-1")).toHaveLength(1);
    expect(screen.queryByText(/^Earlier clip 1/)).toBeNull();
    expect(button("Delete analysis")).toBeTruthy();

  });

  it.each(["Cancel", "Close confirmation"])("restores opener focus on %s", async (label) => {
    view();
    await screen.findByText("Analysis ready");
    const opener = button("Delete clip");
    fireEvent.click(opener);
    click(label);
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(calls("DELETE", "/ai-coach/clips/upload-1")).toHaveLength(0);
  });

  it("restores Privacy focus after deletion removes the opener", async () => {
    view();
    await screen.findByText("Analysis ready");
    click("Delete clip");
    fireEvent.click(screen.getAllByRole("button", { name: "Delete clip" }).at(-1)!);
    await screen.findByText("Clip deleted.");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Privacy"));
  });

  it("does not claim a clip was deleted when deletion is unavailable", async () => {
    routes["DELETE /ai-coach/clips/upload-1"] = [apiError("AI_COACH_DELETION_UNAVAILABLE", 503), empty];
    view();
    await screen.findByText("Analysis ready");
    click("Delete clip");
    const confirm = () => fireEvent.click(screen.getAllByRole("button", { name: "Delete clip" }).at(-1)!);
    confirm();
    await screen.findByText("We couldn't delete this clip.", { exact: false });
    await act(async () => {});
    confirm();
    await screen.findByText("Clip deleted.");
    const [first, second] = keys("DELETE", "/ai-coach/clips/upload-1");
    expect(second).toBe(first);
  });
});

describe("deletion history", () => {
  it("names the clip on each entry and in the confirmation", async () => {
    sessionStorage.setItem("courtside.clip.user-1", JSON.stringify({
      uploadId: "upload-new111", history: [{ uploadId: "upload-old222" }, { uploadId: "upload-old333" }],
      names: { "upload-old222": "serve.mp4" },
    }));
    view();
    await screen.findByText("Latest clip: ID new111");
    expect(screen.getByText("Earlier clip 1: serve.mp4, ID old222")).toBeTruthy();
    expect(screen.getByText("Earlier clip 2: ID old333")).toBeTruthy();
    click("Delete clip (earlier clip 1, serve.mp4, ID old222)");
    expect(screen.getByText(/Clip: serve\.mp4, ID old222\./)).toBeTruthy();
  });

  it("records the chosen file's name with the upload", async () => {
    view();
    await startUpload();
    expect(screen.getByText("Latest clip: serve.mp4, ID load-1")).toBeTruthy();
  });
});

describe("native clip playback controls", () => {
  it("does not autoplay, pauses on seek, and reports a player failure", () => {
    const onError = vi.fn();
    const url = "https://media.example/clip";
    const { rerender } = render(<NativeClipVideo url={url} seek={undefined} onError={onError} />);
    expect(button("Paused at 0 ms")).toBeTruthy();
    click("Play clip");
    expect(button("Playing at 0 ms")).toBeTruthy();
    rerender(<NativeClipVideo url={url} seek={{ positionMs: 500, id: 1 }} onError={onError} />);
    click("Paused at 500 ms");
    expect(onError).toHaveBeenCalledOnce();
    click("Play clip");
    rerender(<NativeClipVideo url={url} seek={{ positionMs: 500, id: 2 }} onError={onError} />);
    expect(button("Paused at 500 ms")).toBeTruthy();
  });
});

describe("HUD data", () => {
  it("seeks to the marker's own time while showing the nearest frame", () => {
    const onSeek = vi.fn();
    render(<ClipHudView onSeek={onSeek} hud={validHud({ ...feedback.hud, markers: [{ offsetMs: 420, phase: "contact" }] })} />);
    click("Contact at 0.42 s");
    expect(onSeek).toHaveBeenLastCalledWith(420);
    expect(screen.getByText("Frame 2 of 2, 0.50 s")).toBeTruthy();
    click("Previous frame");
    expect(onSeek).toHaveBeenLastCalledWith(0);
  });

  it("drops readings that are not finite or plausible", () => {
    const hud = validHud({
      durationMs: 1000,
      frames: [
        { offsetMs: 10, points: [{ landmark: "nose", x: 2, y: 0.5 }], angles: [{ joint: "knee", degrees: 999 }], racketHeadSpeedMps: 9000 },
        { offsetMs: 5, points: [], angles: [], racketHeadSpeedMps: null },
        { offsetMs: 5000, points: [], angles: [], racketHeadSpeedMps: null },
      ],
      markers: [{ offsetMs: 2000, phase: "contact" }],
    });
    expect(hud.frames).toEqual([{ offsetMs: 10, points: [], angles: [], racketHeadSpeedMps: null }]);
    expect(hud.markers).toEqual([]);
    expect(silhouette(hud.frames[0], 100, 100)).toBeNull();
  });
});
