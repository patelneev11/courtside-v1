import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiCoach } from "@/components/AiCoach";
import { AppNav } from "@/components/AppShell";
import { readClipDuration, type CvClipHud } from "@/lib/ai-coach";
import { api, uploadAiCoachClip, type ClipFeedback, type ClipJob } from "@/lib/api";
import { AuthError } from "@/lib/auth";

const account = vi.hoisted(() => ({ id: "adult", isMinor: false }));
vi.mock("next/navigation", () => ({ usePathname: () => "/ai-coach" }));
vi.mock("@/components/AppShell", async (original) => ({
  ...await original<typeof import("@/components/AppShell")>(), useAccount: () => account,
}));
vi.mock("@/lib/api", async (original) => ({
  ...await original<typeof import("@/lib/api")>(), uploadAiCoachClip: vi.fn(),
}));
vi.mock("@/lib/ai-coach", async (original) => ({
  ...await original<typeof import("@/lib/ai-coach")>(), readClipDuration: vi.fn(),
}));

const policy = { maxBytes: 100, maxDurationMs: 5_000, contentTypes: ["video/mp4"] };
const noticeUrl = "https://notices.example.test/ai-coach.json";
const published = { version: "sandbox", text: "Approved notice." };
const respond = (body: unknown) => new Response(JSON.stringify(body));
const noticeFetch = vi.fn();
const grant = { id: "upload", uploadUrl: "https://storage.example.test/put", contentType: "video/mp4", expiresAt: "2099-01-01T00:00:00Z" };
const running: ClipJob = {
  id: "job", uploadId: "upload", status: "running", admittedAt: "2026-01-01T00:00:00Z", deadlineAt: "2026-01-01T00:02:00Z", finishedAt: null, failureCode: null,
};
const result: ClipFeedback = {
  jobId: "job", summary: "Rotate earlier.", recommendations: ["Shadow-swing for two minutes."],
  playbackUrl: "/api/v1/ai-coach/clips/upload/playback?grant=test", playbackExpiresAt: "2099-01-01T00:00:00Z",
  hud: {
    durationMs: 3_000,
    frames: [
      { offsetMs: 0, points: [{ landmark: "wrist", x: .1, y: .2 }, { landmark: "racket_head", x: .25, y: .5 }], angles: [{ joint: "kneeBend", degrees: 43 }], racketHeadSpeedMps: null },
      { offsetMs: 1_000, points: [{ landmark: "racket_head", x: .5, y: .75 }], angles: [], racketHeadSpeedMps: 15 },
      { offsetMs: 2_000, points: [], angles: [], racketHeadSpeedMps: null },
    ],
    markers: [{ offsetMs: 0, phase: "unit_turn" }, { offsetMs: 1_000, phase: "contact" }, { offsetMs: 2_000, phase: "follow_through" }],
  },
};

const select = (file = new File(["clip"], "serve.mp4", { type: "video/mp4" })) =>
  fireEvent.change(screen.getByLabelText("Choose video file"), { target: { files: [file] } });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const seed = () => sessionStorage.setItem("courtside:ai-coach:adult", JSON.stringify({ jobId: "job", uploadId: "upload" }));
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const disabled = (name: string) => (button(name) as HTMLButtonElement).disabled;

beforeEach(() => {
  account.isMinor = false;
  vi.stubEnv("NEXT_PUBLIC_AI_COACH_CONSENT_NOTICE_URL", noticeUrl);
  noticeFetch.mockReset().mockImplementation(async () => respond(published));
  vi.stubGlobal("fetch", noticeFetch);
  vi.mocked(readClipDuration).mockReset().mockResolvedValue(2_000);
  vi.mocked(uploadAiCoachClip).mockReset().mockResolvedValue(undefined);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.spyOn(api, "createAiCoachClipUpload").mockResolvedValue(grant);
  vi.spyOn(api, "createAiCoachClipJob").mockResolvedValue({ jobId: "job" });
  vi.spyOn(api, "getAiCoachClipJob").mockResolvedValue(running);
  Object.assign(HTMLDialogElement.prototype, {
    close(this: HTMLDialogElement) { this.removeAttribute("open"); },
    showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the current AI Coach nav link and blocks upload when limits are not configured", () => {
  render(<><AppNav account={{ ...account, roles: ["player"], name: null, image: null, email: "", emailVerified: null, createdAt: "", updatedAt: "" }} /><AiCoach policy={null} /></>);
  expect(screen.getByRole("link", { name: "AI Coach" }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByText("Clip limits are unavailable right now.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Choose a clip" })).toBeNull();
  expect(screen.queryByLabelText("Choose video file")).toBeNull();
});

it("shows limits and rejects unsupported, oversized and overlong clips before transfer", async () => {
  render(<AiCoach policy={policy} />);
  expect(screen.getByText(/Upload a video of your swing/)).toBeTruthy();
  expect(button("Choose a clip")).toBeTruthy();
  expect(screen.getByText(/Up to 100 B. Up to 5 seconds/)).toBeTruthy();
  select(new File(["clip"], "clip.txt", { type: "text/plain" }));
  expect(screen.getByText("Choose a supported video file.")).toBeTruthy();
  select(new File(["a".repeat(101)], "large.mp4", { type: "video/mp4" }));
  expect(screen.getByText("This clip is larger than 100 B.")).toBeTruthy();
  vi.mocked(readClipDuration).mockResolvedValueOnce(5_001);
  select();
  expect(await screen.findByText("This clip is longer than 5 seconds.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Upload clip" })).toBeNull();
  expect(api.createAiCoachClipUpload).not.toHaveBeenCalled();
});

it("reports transfer bytes and cancels without admitting a job or discarding the selection", async () => {
  vi.mocked(uploadAiCoachClip).mockImplementationOnce((_grant, _file, signal, progress) => new Promise((_resolve, reject) => {
    progress(43);
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  expect(await screen.findByRole("progressbar", { name: "Uploading clip, 43%" })).toBeTruthy();
  click("Cancel upload");
  expect(await screen.findByText("Upload canceled.")).toBeTruthy();
  expect(screen.getByText("serve.mp4")).toBeTruthy();
  expect(api.createAiCoachClipJob).not.toHaveBeenCalled();
  click("Upload clip");
  expect(await screen.findByText("Analyzing your clip")).toBeTruthy();
  expect(api.createAiCoachClipUpload).toHaveBeenCalledOnce();
});

it("retains the selection and retries a failed transfer with the same grant", async () => {
  vi.mocked(uploadAiCoachClip).mockRejectedValueOnce(new Error("network"));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  expect(await screen.findByText("We couldn't upload your clip.")).toBeTruthy();
  expect(screen.getByText("serve.mp4")).toBeTruthy();
  click("Try again");
  expect(await screen.findByText("Analyzing your clip")).toBeTruthy();
  expect(api.createAiCoachClipUpload).toHaveBeenCalledOnce();
  expect(api.createAiCoachClipJob).toHaveBeenCalledOnce();
});

it("checks a lost admission with the same key and upload, even after reopening", async () => {
  vi.mocked(api.createAiCoachClipJob).mockRejectedValueOnce(new Error("lost response"));
  const view = render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  expect(await screen.findByText("We couldn't start your analysis.")).toBeTruthy();
  view.unmount();
  render(<AiCoach policy={policy} />);
  click("Start analysis");
  await screen.findByText("Analyzing your clip");
  expect(uploadAiCoachClip).toHaveBeenCalledOnce();
  expect(api.createAiCoachClipJob).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.createAiCoachClipJob).mock.calls[1]).toEqual(vi.mocked(api.createAiCoachClipJob).mock.calls[0]);
  click("Check status");
  await waitFor(() => expect(api.getAiCoachClipJob).toHaveBeenCalledTimes(2));
  expect(api.createAiCoachClipJob).toHaveBeenCalledTimes(2);
});

it("finishes an incomplete transfer with the same grant and admission key before trying admission again", async () => {
  const admit = vi.mocked(api.createAiCoachClipJob).mockRejectedValueOnce(new AuthError("CLIP_UPLOAD_INCOMPLETE", 409));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  await screen.findByText("The upload isn't complete.");
  click("Try again");
  await screen.findByText("Analyzing your clip");
  expect(api.createAiCoachClipUpload).toHaveBeenCalledOnce();
  expect(uploadAiCoachClip).toHaveBeenCalledTimes(2);
  expect(admit.mock.calls[1]).toEqual(admit.mock.calls[0]);
});

it("retains a resumed admission key when the upload is incomplete and no local file is available", async () => {
  const pending = { uploadId: "upload", jobKey: "saved-admission-key" };
  sessionStorage.setItem("courtside:ai-coach:adult", JSON.stringify({ uploadId: pending.uploadId, pending }));
  const admit = vi.mocked(api.createAiCoachClipJob).mockRejectedValueOnce(new AuthError("CLIP_UPLOAD_INCOMPLETE", 409));
  render(<AiCoach policy={policy} />);
  click("Start analysis");
  await screen.findByText("The upload isn't complete.");
  expect(JSON.parse(sessionStorage.getItem("courtside:ai-coach:adult") ?? "{}").pending).toEqual(pending);
  click("Try again");
  await screen.findByText("Analyzing your clip");
  expect(admit.mock.calls).toEqual([
    [{ uploadId: pending.uploadId }, pending.jobKey],
    [{ uploadId: pending.uploadId }, pending.jobKey],
  ]);
  expect(uploadAiCoachClip).not.toHaveBeenCalled();
});

it("uses a new upload and admission key if an incomplete upload expires before retry", async () => {
  const expiresAt = Date.now() + 60_000;
  const replacement = { ...grant, id: "replacement" };
  const presign = vi.mocked(api.createAiCoachClipUpload)
    .mockResolvedValueOnce({ ...grant, expiresAt: new Date(expiresAt).toISOString() })
    .mockResolvedValueOnce(replacement);
  const admit = vi.mocked(api.createAiCoachClipJob).mockRejectedValueOnce(new AuthError("CLIP_UPLOAD_INCOMPLETE", 409));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  await screen.findByText("The upload isn't complete.");
  const clock = vi.spyOn(Date, "now").mockReturnValue(expiresAt + 1);
  click("Try again");
  clock.mockRestore();
  await screen.findByText("Analyzing your clip");
  expect(presign).toHaveBeenCalledTimes(2);
  expect(presign.mock.calls[1][1]).not.toBe(presign.mock.calls[0][1]);
  expect(admit).toHaveBeenCalledTimes(2);
  expect(admit.mock.calls[1][0]).toEqual({ uploadId: replacement.id });
  expect(admit.mock.calls[1][1]).not.toBe(admit.mock.calls[0][1]);
});

it.each([
  ["CLIP_UPLOAD_CONSUMED", "This upload was already used."],
  ["CLIP_UPLOAD_NOT_FOUND", "This clip is unavailable."],
])("does not resubmit an upload after %s", async (code, message) => {
  vi.mocked(api.createAiCoachClipJob).mockRejectedValueOnce(new AuthError(code, 409));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  await screen.findByText(message);
  expect(button("Choose a clip")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Try again|Start analysis/ })).toBeNull();
});

it.each([
  ["AI_COACH_QUOTA_EXHAUSTED", "You've used this month's analyses."],
  ["AI_COACH_USER_SPEND_CAP", "Analysis has reached your account's monthly limit."],
  ["AI_COACH_CAPACITY_UNAVAILABLE", "Analysis is temporarily unavailable."],
])("presents %s without a tier wall and honors Retry-After", async (code, message) => {
  vi.mocked(api.createAiCoachClipJob).mockRejectedValueOnce(new AuthError(code, 429, "3600"));
  const view = render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  expect(await screen.findByText(message)).toBeTruthy();
  if (code === "AI_COACH_QUOTA_EXHAUSTED") expect(screen.getByText(/^Resets /)).toBeTruthy();
  expect(disabled(code === "AI_COACH_CAPACITY_UNAVAILABLE" ? "Try again" : "Start analysis")).toBe(true);
  expect(screen.queryByRole("link", { name: "View current plan" })).toBeNull();
  view.unmount();
  render(<AiCoach policy={policy} />);
  expect(screen.getByText(message)).toBeTruthy();
  expect(disabled(code === "AI_COACH_CAPACITY_UNAVAILABLE" ? "Try again" : "Start analysis")).toBe(true);
});

it.each(["ENTITLEMENT_REQUIRED", "AGE_INELIGIBLE", "MINOR_AI_COACH_RESTRICTED"])("blocks when the server reports %s", async (code) => {
  vi.mocked(api.createAiCoachClipUpload).mockRejectedValueOnce(new AuthError(code, 403));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  expect(await screen.findByText(code === "ENTITLEMENT_REQUIRED" ? "Your current plan doesn't include clip analysis." : /available only to adults|requires age screening/)).toBeTruthy();
  expect(uploadAiCoachClip).not.toHaveBeenCalled();
});

it.each([true, undefined, null, "false"])("does not offer adult-only actions without an explicit adult flag (%s)", (isMinor) => {
  account.isMinor = isMinor as boolean;
  seed();
  render(<AiCoach policy={policy} />);
  expect(screen.getByText(/available only to adults|requires age screening/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Choose a clip" })).toBeNull();
  expect(api.getAiCoachClipJob).not.toHaveBeenCalled();
});

it("requires both affirmative consent choices, preserves the clip and confirms revocation", async () => {
  vi.mocked(api.createAiCoachClipUpload).mockRejectedValueOnce(new AuthError("CONSENT_REQUIRED", 403));
  const grantConsent = vi.spyOn(api, "grantAiCoachConsent").mockResolvedValue(undefined);
  const revoke = vi.spyOn(api, "revokeAiCoachConsent").mockResolvedValue(undefined);
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  await screen.findByRole("button", { name: "Grant consent" });
  expect(disabled("Grant consent")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "I agree to video processing." }));
  expect(disabled("Grant consent")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: "I agree to health data processing." }));
  click("Grant consent");
  expect(await screen.findByText("serve.mp4")).toBeTruthy();
  expect(grantConsent).toHaveBeenCalledWith({ policyVersion: "sandbox", video: true, health: true }, expect.any(String));
  click("Withdraw consent");
  const dialog = screen.getByRole("dialog", { name: "Withdraw AI Coach consent?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw consent" }));
  expect(await screen.findByText("Consent withdrawn.")).toBeTruthy();
  expect(revoke).toHaveBeenCalledOnce();
});

it("does not grant stale consent after a policy version mismatch", async () => {
  vi.mocked(api.createAiCoachClipUpload).mockRejectedValueOnce(new AuthError("CONSENT_REQUIRED", 403));
  vi.spyOn(api, "grantAiCoachConsent").mockRejectedValueOnce(new AuthError("CONSENT_VERSION_MISMATCH", 409));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  fireEvent.click(await screen.findByRole("checkbox", { name: "I agree to video processing." }));
  fireEvent.click(screen.getByRole("checkbox", { name: "I agree to health data processing." }));
  click("Grant consent");
  expect(await screen.findByText(/consent notice has changed/)).toBeTruthy();
  expect(await screen.findByText(/approved consent notice isn.t available yet/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Grant consent" })).toBeNull();
  expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
});

it("requests a fresh upload grant after canceling and re-granting revoked consent", async () => {
  const freshGrant = { ...grant, id: "fresh-upload", uploadUrl: "https://storage.example.test/fresh-put" };
  vi.mocked(api.createAiCoachClipUpload).mockResolvedValueOnce(grant).mockResolvedValueOnce(freshGrant);
  vi.mocked(uploadAiCoachClip).mockImplementationOnce((_grant, _file, signal, progress) => new Promise((_resolve, reject) => {
    progress(43);
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  vi.spyOn(api, "revokeAiCoachConsent").mockResolvedValue(undefined);
  vi.spyOn(api, "grantAiCoachConsent").mockResolvedValue(undefined);
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  await screen.findByRole("progressbar", { name: "Uploading clip, 43%" });
  click("Cancel upload");
  await screen.findByText("Upload canceled.");
  click("Withdraw consent");
  fireEvent.click(within(screen.getByRole("dialog", { name: "Withdraw AI Coach consent?" })).getByRole("button", { name: "Withdraw consent" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "I agree to video processing." }));
  fireEvent.click(screen.getByRole("checkbox", { name: "I agree to health data processing." }));
  click("Grant consent");
  await screen.findByText("AI Coach consent saved. You can continue with your clip.");
  click("Upload clip");
  await screen.findByText("Analyzing your clip");
  const grants = vi.mocked(api.createAiCoachClipUpload).mock.calls;
  expect(grants).toHaveLength(2);
  expect(grants[1][1]).not.toBe(grants[0][1]);
  expect(uploadAiCoachClip).toHaveBeenLastCalledWith(freshGrant, expect.any(File), expect.any(AbortSignal), expect.any(Function));
  expect(api.createAiCoachClipJob).toHaveBeenCalledExactlyOnceWith({ uploadId: freshGrant.id }, expect.any(String));
});

it("resumes the saved job, pauses while hidden/offline, recovers a poll error and stops when ready", async () => {
  seed();
  vi.useFakeTimers();
  const poll = vi.mocked(api.getAiCoachClipJob)
    .mockResolvedValueOnce({ ...running, status: "queued" })
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce(running)
    .mockResolvedValueOnce({ ...running, status: "succeeded" });
  render(<AiCoach policy={policy} />);
  await tick();
  expect(screen.getByText("Waiting to analyze")).toBeTruthy();
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  await tick(10_000);
  expect(poll).toHaveBeenCalledOnce();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  await tick(10_000);
  expect(poll).toHaveBeenCalledOnce();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await tick();
  expect(screen.getByText("We couldn't check your analysis. Don't upload again.")).toBeTruthy();
  click("Check status");
  await tick();
  expect(screen.getByText("Analyzing your clip")).toBeTruthy();
  await tick(3_000);
  expect(screen.getByText("Analysis ready.")).toBeTruthy();
  expect(button("View feedback")).toBeTruthy();
  await tick(10_000);
  expect(poll).toHaveBeenCalledTimes(4);
  expect(api.createAiCoachClipJob).not.toHaveBeenCalled();
});

it.each([
  ["expired", "DEADLINE_EXCEEDED", "Analysis took too long."],
  ["failed", "ANALYSIS_FAILED", "We couldn't analyze this clip."],
  ["failed", "CONSENT_REVOKED", "Consent was withdrawn."],
] as const)("shows the terminal %s/%s result without retrying analysis", async (status, failureCode, message) => {
  seed();
  vi.mocked(api.getAiCoachClipJob).mockResolvedValueOnce({ ...running, status, failureCode });
  render(<AiCoach policy={policy} />);
  expect(await screen.findByText(message)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "View feedback" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Check status" })).toBeNull();
  expect(api.createAiCoachClipJob).not.toHaveBeenCalled();
});

it("plays only on request, seeks by frame and phase, draws a HUD and preserves text when the video fails", async () => {
  seed();
  vi.mocked(api.getAiCoachClipJob).mockResolvedValueOnce({ ...running, status: "succeeded" });
  vi.spyOn(api, "getAiCoachClipFeedback").mockResolvedValue({
    ...result,
    hud: { ...result.hud, frames: result.hud.frames.slice(0, 2) },
  });
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const view = render(<AiCoach policy={policy} />);
  await screen.findByRole("button", { name: "View feedback" });
  click("View feedback");
  expect(await screen.findByText("Rotate earlier.")).toBeTruthy();
  const video = screen.getByLabelText("Analyzed clip") as HTMLVideoElement;
  expect(video.autoplay).toBe(false);
  expect(disabled("Next frame")).toBe(true);
  fireEvent.loadedMetadata(video);
  expect(play).not.toHaveBeenCalled();
  click("Play clip");
  expect(play).toHaveBeenCalledOnce();
  expect(button("Biomechanical HUD").getAttribute("aria-pressed")).toBe("true");
  expect(view.container.querySelector(".cs-clip-overlay circle")?.getAttribute("cx")).toBe("25");
  expect(view.container.querySelector(".cs-clip-overlay path")).toBeNull();
  click("Biomechanical HUD");
  expect(view.container.querySelector(".cs-clip-overlay")).toBeNull();
  click("Biomechanical HUD");
  click("Next frame");
  expect(video.currentTime).toBe(1);
  expect(view.container.querySelector(".cs-clip-overlay polyline")?.getAttribute("points")).toBe("25,50 50,75");
  expect(view.container.querySelector(".cs-clip-overlay circle")?.getAttribute("cx")).toBe("50");
  expect(within(screen.getByLabelText("Current frame measurements")).getByText("15 m/s")).toBeTruthy();
  let onFrame: VideoFrameRequestCallback | undefined;
  video.requestVideoFrameCallback = vi.fn((receive) => { onFrame = receive; return 1; });
  video.cancelVideoFrameCallback = vi.fn();
  fireEvent.play(video);
  act(() => onFrame?.(0, { mediaTime: 0 } as VideoFrameCallbackMetadata));
  expect(view.container.querySelector(".cs-clip-overlay polyline")).toBeNull();
  expect(within(screen.getByLabelText("Current frame measurements")).getByText("43°")).toBeTruthy();
  act(() => onFrame?.(0, { mediaTime: 2.5 } as VideoFrameCallbackMetadata));
  expect(view.container.querySelector(".cs-clip-overlay polyline")?.getAttribute("points")).toBe("25,50 50,75");
  expect(view.container.querySelector(".cs-clip-overlay circle")).toBeNull();
  expect(screen.queryByLabelText("Current frame measurements")).toBeNull();
  fireEvent.pause(video);
  expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(1);
  video.currentTime = 1;
  fireEvent.seeked(video);
  click("Previous frame");
  expect(video.currentTime).toBe(0);
  click(/^Follow-through,/);
  expect(video.currentTime).toBe(2);
  fireEvent.change(screen.getByRole("slider", { name: "Clip position" }), { target: { value: "1500" } });
  expect(video.currentTime).toBe(1.5);
  const callouts = within(screen.getByRole("list", { name: "Movement callouts" }));
  expect(callouts.getByText("43°")).toBeTruthy();
  expect(callouts.getByText("15 m/s")).toBeTruthy();
  expect(screen.getAllByText("Not measured").length).toBeGreaterThan(0);
  fireEvent.error(video);
  expect(screen.getByText("We couldn't play your clip.")).toBeTruthy();
  expect(screen.getByText("Rotate earlier.")).toBeTruthy();
  expect(screen.getByRole("list", { name: "Movement callouts" })).toBeTruthy();
  expect(screen.getByText("Shadow-swing for two minutes.")).toBeTruthy();
});

it("recovers from a feedback load error and shows empty movement and drill sections", async () => {
  seed();
  vi.mocked(api.getAiCoachClipJob).mockResolvedValueOnce({ ...running, status: "succeeded" });
  vi.spyOn(api, "getAiCoachClipFeedback").mockRejectedValueOnce(new Error("network"))
    .mockResolvedValue({ ...result, recommendations: [], hud: { durationMs: 3000, frames: [], markers: [] } });
  render(<AiCoach policy={policy} />);
  await screen.findByRole("button", { name: "View feedback" });
  click("View feedback");
  expect(await screen.findByText("We couldn't load your feedback.")).toBeTruthy();
  click("Try again");
  expect(await screen.findByText("No movement details for this clip.")).toBeTruthy();
  expect(screen.getByText("No recommendations for this clip.")).toBeTruthy();
});

const unavailableMetric = { measurementStatus: "unavailable", value: null } as const;
const cvHud: CvClipHud = {
  durationMs: 3000, frames: [], markers: [], schemaVersion: "cv_v1",
  videoMetadata: { durationMs: 3000, fps: 30, width: 1000, height: 500, frameCount: 3, supportsByteRanges: true },
  poseFrames: [
    { frameIndex: 0, timestampMs: 0, landmarks: [
      { name: "left_shoulder", x: .2, y: .3, confidence: .9 },
      { name: "left_elbow", x: .4, y: .5, confidence: .9 },
      { name: "left_wrist", x: .6, y: .7, confidence: .24 },
    ] },
    { frameIndex: 1, timestampMs: 417.25, landmarks: [
      { name: "left_shoulder", x: .3, y: .4, confidence: .9 },
      { name: "left_elbow", x: .5, y: .6, confidence: .9 },
    ] },
    { frameIndex: 2, timestampMs: 1300.5, landmarks: [] },
  ],
  strokePhases: [
    { phase: "unit_turn", frameIndex: 0, timestampMs: 0, confidence: .8 },
    { phase: "trophy", frameIndex: 1, timestampMs: 417.25, confidence: .8 },
    { phase: "contact", frameIndex: 2, timestampMs: 1300.5, confidence: .9 },
  ],
  biomechanics: {
    hipRotationDeg: { measurementStatus: "measured", value: -27 },
    shoulderRotationDeg: unavailableMetric,
    kneeBendDeg: { measurementStatus: "measured", value: 0 },
    elbowExtensionDeg: unavailableMetric, contactPointHeightM: unavailableMetric,
    tossOffsetM: unavailableMetric, racketHeadSpeedMps: unavailableMetric,
    kineticChainTiming: { measurementStatus: "measured", value: [
      { segment: "hips", timestampMs: 310 }, { segment: "arm", timestampMs: 440 },
    ] },
  },
};

async function openCvFeedback(hud: CvClipHud) {
  seed();
  vi.mocked(api.getAiCoachClipJob).mockResolvedValueOnce({ ...running, status: "succeeded" });
  vi.spyOn(api, "getAiCoachClipFeedback").mockResolvedValue({ ...result, hud });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const view = render(<AiCoach policy={policy} />);
  fireEvent.click(await screen.findByRole("button", { name: "View feedback" }));
  const video = await screen.findByLabelText<HTMLVideoElement>("Analyzed clip");
  fireEvent.loadedMetadata(video);
  return { video, ...view };
}

it("syncs confident COCO joints to variable timestamps and seeks phases with the keyboard", async () => {
  const { video, container } = await openCvFeedback(cvHud);
  const skeleton = screen.getByRole("img", { name: "Measured pose skeleton" });
  expect(skeleton.querySelectorAll("circle")).toHaveLength(2);
  expect(skeleton.querySelectorAll("line")).toHaveLength(1);
  expect(skeleton.querySelector("line")?.getAttribute("x1")).toBe("200");
  expect(container.querySelector(".cs-clip-overlay polyline")).toBeNull();
  expect(screen.getByText("No racket-head trace is available for this clip.")).toBeTruthy();

  video.currentTime = .417;
  fireEvent.timeUpdate(video);
  expect(skeleton.querySelector("line")?.getAttribute("x1")).toBe("200");
  const trophy = button(/^Trophy,/);
  trophy.focus();
  await userEvent.keyboard("{Enter}");
  expect(video.currentTime).toBe(.41725);
  expect(trophy.getAttribute("aria-current")).toBe("step");
  expect(skeleton.querySelector("line")?.getAttribute("x1")).toBe("300");
  video.currentTime = 1.4;
  fireEvent.timeUpdate(video);
  expect(button(/^Contact,/).getAttribute("aria-current")).toBe("step");
  expect(screen.queryByRole("img", { name: "Measured pose skeleton" })).toBeNull();

  const metrics = within(screen.getByRole("region", { name: "Biomechanical measurements" }));
  expect(metrics.getByText("-27°")).toBeTruthy();
  expect(metrics.getByText("0°")).toBeTruthy();
  expect(metrics.getAllByText("Not measured")).toHaveLength(5);
  expect(within(metrics.getByRole("list", { name: "Kinetic chain peaks" })).getAllByRole("listitem").map((item) => item.textContent))
    .toEqual(["hips · 0.31 s", "arm · 0.44 s"]);
});

it("shows real racket tracking when present without substituting missing body pose or timing", async () => {
  const { video, container } = await openCvFeedback({
    ...cvHud, frames: result.hud.frames,
    poseFrames: cvHud.poseFrames.map((frame) => ({ ...frame, landmarks: [] })),
    biomechanics: { ...cvHud.biomechanics, kineticChainTiming: unavailableMetric },
  });
  video.currentTime = 1;
  fireEvent.timeUpdate(video);
  expect(container.querySelector(".cs-clip-overlay polyline")?.getAttribute("points")).toBe("25,50 50,75");
  expect(screen.queryByRole("img", { name: "Measured pose skeleton" })).toBeNull();
  expect(screen.getByText("No reliable body pose was measured for this clip.")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Kinetic chain peaks" })).toBeNull();
  expect(screen.getByText("Kinetic chain timing").nextElementSibling?.textContent).toBe("Not measured");
});

it("refreshes expired playback without losing text, but clears results if consent is denied", async () => {
  vi.useFakeTimers();
  seed();
  vi.mocked(api.getAiCoachClipJob).mockResolvedValueOnce({ ...running, status: "succeeded" });
  const refreshed = { playbackUrl: "/api/v1/ai-coach/clips/upload/playback?grant=renewed", expiresAt: result.playbackExpiresAt };
  const feedback = vi.spyOn(api, "getAiCoachClipFeedback").mockResolvedValue({
    ...result, playbackExpiresAt: new Date(Date.now() + 10_000).toISOString(),
  });
  const renew = vi.spyOn(api, "renewAiCoachClipPlayback")
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce(refreshed)
    .mockRejectedValueOnce(new AuthError("CONSENT_REQUIRED", 403));
  render(<AiCoach policy={policy} />);
  await tick();
  click("View feedback");
  await tick();
  expect(screen.getByText("Rotate earlier.")).toBeTruthy();
  const expired = screen.getByLabelText<HTMLVideoElement>("Analyzed clip");
  const pause = vi.spyOn(expired, "pause").mockImplementation(() => {});
  const load = vi.spyOn(expired, "load").mockImplementation(() => {});
  await tick(10_000);
  expect(screen.queryByLabelText("Analyzed clip")).toBeNull();
  expect(expired.hasAttribute("src")).toBe(false);
  expect(pause).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();
  click("Refresh playback");
  await tick();
  expect(screen.getByText("We couldn't refresh playback. Try again.")).toBeTruthy();
  expect(screen.getByText("Rotate earlier.")).toBeTruthy();
  click("Refresh playback");
  await tick();
  const video = screen.getByLabelText("Analyzed clip");
  expect(video.getAttribute("src")).toBe(refreshed.playbackUrl);
  fireEvent.error(video);
  click("Refresh playback");
  await tick();
  expect(screen.getByText("Feedback is no longer available without consent for this clip.")).toBeTruthy();
  expect(screen.queryByText("Rotate earlier.")).toBeNull();
  expect(screen.queryByRole("list", { name: "Movement callouts" })).toBeNull();
  expect(feedback).toHaveBeenCalledOnce();
  expect(renew.mock.calls).toEqual([["upload"], ["upload"], ["upload"]]);
});

it("reloads failed playback after refreshing an unchanged grant", async () => {
  seed();
  vi.mocked(api.getAiCoachClipJob).mockResolvedValueOnce({ ...running, status: "succeeded" });
  const feedback = vi.spyOn(api, "getAiCoachClipFeedback").mockResolvedValue(result);
  const renew = vi.spyOn(api, "renewAiCoachClipPlayback").mockResolvedValue({
    playbackUrl: result.playbackUrl, expiresAt: result.playbackExpiresAt,
  });
  render(<AiCoach policy={policy} />);
  await screen.findByRole("button", { name: "View feedback" });
  click("View feedback");
  const before = await screen.findByLabelText("Analyzed clip");
  fireEvent.error(before);
  click("Refresh playback");
  const after = await screen.findByLabelText("Analyzed clip");
  expect(after).not.toBe(before);
  expect(after.getAttribute("src")).toBe(result.playbackUrl);
  expect(screen.queryByText("We couldn't play your clip.")).toBeNull();
  expect(feedback).toHaveBeenCalledOnce();
  expect(renew).toHaveBeenCalledExactlyOnceWith("upload");
});

it("deletes the job separately from its source clip, and retries deletion failures", async () => {
  seed();
  const removeJob = vi.spyOn(api, "deleteAiCoachClipJob").mockResolvedValue(undefined);
  const removeClip = vi.spyOn(api, "deleteAiCoachClip").mockRejectedValueOnce(new Error("network")).mockResolvedValue(undefined);
  render(<AiCoach policy={policy} />);
  await screen.findByText("Analyzing your clip");
  click("Delete analysis");
  fireEvent.click(within(screen.getByRole("dialog", { name: "Delete this analysis?" })).getByRole("button", { name: "Delete analysis" }));
  expect(await screen.findByText("Analysis deleted.")).toBeTruthy();
  expect(removeJob).toHaveBeenCalledWith("job", expect.any(String));
  expect(removeClip).not.toHaveBeenCalled();
  click("Delete clip");
  const dialog = within(screen.getByRole("dialog", { name: "Delete this clip?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Delete clip" }));
  expect(await dialog.findByText("We couldn't delete this clip. Try again.")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Delete clip" }));
  expect(await screen.findByText("Clip deleted.")).toBeTruthy();
  expect(removeClip).toHaveBeenCalledWith("upload", expect.any(String));
  expect(removeClip.mock.calls[1]).toEqual(removeClip.mock.calls[0]);
  expect(screen.queryByRole("button", { name: "Delete clip" })).toBeNull();
});

it("lets an incomplete upload be replaced with a new file, upload key and admission key", async () => {
  sessionStorage.setItem("courtside:ai-coach:adult", JSON.stringify({ pending: { uploadId: "upload", jobKey: "old-key" }, uploadId: "upload" }));
  vi.mocked(api.createAiCoachClipJob).mockRejectedValueOnce(new AuthError("CLIP_UPLOAD_INCOMPLETE", 409));
  render(<AiCoach policy={policy} />);
  expect(disabled("Choose a clip")).toBe(true);
  click("Start analysis");
  await screen.findByText("The upload isn't complete.");
  expect(disabled("Choose a file to re-upload")).toBe(false);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  expect(await screen.findByText("Analyzing your clip")).toBeTruthy();
  expect(api.createAiCoachClipUpload).toHaveBeenCalledOnce();
  expect(uploadAiCoachClip).toHaveBeenCalledOnce();
  expect(vi.mocked(api.createAiCoachClipJob).mock.calls[1]![1]).not.toBe("old-key");
});

const askForConsent = async () => {
  vi.mocked(api.createAiCoachClipJob).mockRejectedValueOnce(new AuthError("CONSENT_REQUIRED", 403));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  await screen.findByRole("heading", { name: "AI Coach consent" });
};
const agree = () => screen.getAllByRole("checkbox").forEach((box) => fireEvent.click(box));

it("never resubmits a stale version and offers consent again only with the updated notice", async () => {
  const consent = vi.spyOn(api, "grantAiCoachConsent").mockResolvedValue(undefined as never)
    .mockRejectedValueOnce(new AuthError("CONSENT_VERSION_MISMATCH", 409));
  await askForConsent();
  expect(await screen.findByText("Approved notice.")).toBeTruthy();
  expect(noticeFetch).toHaveBeenCalledWith(noticeUrl, expect.objectContaining({ credentials: "omit", cache: "no-store" }));
  agree();
  click("Grant consent");
  const message = await screen.findByText(/consent notice has changed/);
  await waitFor(() => expect(document.activeElement?.contains(message)).toBe(true));
  expect(await screen.findByText(/approved consent notice isn't available yet/)).toBeTruthy();
  expect(screen.queryByText("Approved notice.")).toBeNull();
  expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Grant consent" })).toBeNull();

  noticeFetch.mockImplementation(async () => respond({ version: "sandbox-2", text: "Updated notice." }));
  click("Reload consent notice");
  expect(await screen.findByText("Updated notice.")).toBeTruthy();
  expect(screen.getByText("Notice version sandbox-2")).toBeTruthy();
  expect(disabled("Grant consent")).toBe(true);
  agree();
  click("Grant consent");
  expect(await screen.findByText(/AI Coach consent saved/)).toBeTruthy();
  expect(consent.mock.calls.map(([input]) => input.policyVersion)).toEqual(["sandbox", "sandbox-2"]);
  expect(consent.mock.calls[1]![1]).not.toBe(consent.mock.calls[0]![1]);
});

it("reloads the notice when admission rejects the version that was granted", async () => {
  const consent = vi.spyOn(api, "grantAiCoachConsent").mockResolvedValue(undefined as never);
  await askForConsent();
  await screen.findByText("Approved notice.");
  agree();
  click("Grant consent");
  await screen.findByText(/AI Coach consent saved/);
  vi.mocked(api.createAiCoachClipJob).mockRejectedValueOnce(new AuthError("CONSENT_VERSION_MISMATCH", 409));
  noticeFetch.mockImplementation(async () => respond({ version: "sandbox-2", text: "Updated notice." }));
  click(/Upload clip|Start analysis/);
  expect(await screen.findByText("Updated notice.")).toBeTruthy();
  expect(screen.getByText(/consent notice has changed/)).toBeTruthy();
  expect(disabled("Grant consent")).toBe(true);
  agree();
  click("Grant consent");
  await screen.findByText(/AI Coach consent saved/);
  expect(consent.mock.calls[1]![0].policyVersion).toBe("sandbox-2");
});

it.each([
  ["no URL is configured", () => vi.stubEnv("NEXT_PUBLIC_AI_COACH_CONSENT_NOTICE_URL", "")],
  ["the URL is not HTTPS", () => vi.stubEnv("NEXT_PUBLIC_AI_COACH_CONSENT_NOTICE_URL", "http://notices.example.test/n.json")],
  ["the request fails", () => noticeFetch.mockRejectedValue(new Error("offline"))],
  ["the response is an error", () => noticeFetch.mockImplementation(async () => new Response("", { status: 503 }))],
  ["the text is missing", () => noticeFetch.mockImplementation(async () => respond({ version: "v1" }))],
  ["the version is too long", () => noticeFetch.mockImplementation(async () => respond({ version: "v".repeat(65), text: "Notice." }))],
])("blocks consent when %s", async (_reason, arrange) => {
  arrange();
  await askForConsent();
  expect(await screen.findByText(/approved consent notice isn't available yet/)).toBeTruthy();
  expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Grant consent" })).toBeNull();
});

async function openFeedback() {
  seed();
  vi.mocked(api.getAiCoachClipJob).mockResolvedValueOnce({ ...running, status: "succeeded" });
  render(<AiCoach policy={policy} />);
  await screen.findByRole("button", { name: "View feedback" });
  click("View feedback");
}

it("drops the cached ready status when feedback is unavailable and rechecks on request", async () => {
  vi.spyOn(api, "getAiCoachClipFeedback").mockRejectedValue(new AuthError("AI_COACH_FEEDBACK_UNAVAILABLE", 409));
  await openFeedback();
  expect(await screen.findByText("Feedback isn't available.")).toBeTruthy();
  expect(screen.queryByText("Analysis ready.")).toBeNull();
  expect(screen.queryByRole("button", { name: "View feedback" })).toBeNull();
  click("Check status");
  expect(await screen.findByText("Analyzing your clip")).toBeTruthy();
  expect(api.getAiCoachClipJob).toHaveBeenCalledTimes(2);
});

it.each([
  ["AGE_INELIGIBLE", "Clip analysis requires age screening."],
  ["MINOR_AI_COACH_RESTRICTED", "Clip analysis is available only to adults."],
])("keeps feedback withheld and owner deletion reachable after %s", async (code, message) => {
  vi.spyOn(api, "getAiCoachClipFeedback").mockRejectedValue(new AuthError(code, 403));
  await openFeedback();
  expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
  for (const name of ["View feedback", "Check status", "Back to analysis"]) expect(screen.queryByRole("button", { name })).toBeNull();
  expect(button("Delete clip")).toBeTruthy();
  expect(button("Delete analysis")).toBeTruthy();
});

it("does not autofocus the analysis heading on initial load", () => {
  render(<AiCoach policy={policy} />);
  expect(screen.getByRole("heading", { name: "Analyze a clip", level: 2 })).toBeTruthy();
  expect(document.activeElement).toBe(document.body);
});

it("moves focus to the panel heading after deleting a standalone clip", async () => {
  sessionStorage.setItem("courtside:ai-coach:adult", JSON.stringify({ uploadId: "upload" }));
  vi.spyOn(api, "deleteAiCoachClip").mockResolvedValue(undefined);
  render(<AiCoach policy={policy} />);
  button("Delete clip").focus();
  click("Delete clip");
  const confirm = within(screen.getByRole("dialog")).getByRole("button", { name: "Delete clip" });
  confirm.focus();
  fireEvent.click(confirm);
  await screen.findByText("Clip deleted.");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Analyze a clip" })));
});

it("shows the server admission time and deadline while a job is active", async () => {
  seed();
  render(<AiCoach policy={policy} />);
  const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });
  expect((await screen.findByText(/Analysis deadline/)).textContent)
    .toBe(`Submitted at ${clock.format(new Date(running.admittedAt))}. Analysis deadline ${clock.format(new Date(running.deadlineAt))}.`);
});

it.each([
  ["oversized", new File(["a".repeat(101)], "large.mp4", { type: "video/mp4" }), 2_000, "This clip is larger than 100 B."],
  ["overlong", new File(["long"], "long.mp4", { type: "video/mp4" }), 5_001, "This clip is longer than 5 seconds."],
])("keeps the saved retry when an incomplete upload's replacement is %s", async (_kind, file, duration, message) => {
  sessionStorage.setItem("courtside:ai-coach:adult", JSON.stringify({ pending: { uploadId: "upload", jobKey: "old-key" }, uploadId: "upload" }));
  vi.mocked(api.createAiCoachClipJob).mockRejectedValueOnce(new AuthError("CLIP_UPLOAD_INCOMPLETE", 409));
  render(<AiCoach policy={policy} />);
  click("Start analysis");
  await screen.findByText("The upload isn't complete.");
  vi.mocked(readClipDuration).mockResolvedValueOnce(duration);
  select(file);
  expect(await screen.findByText(message)).toBeTruthy();
  expect(disabled("Choose a file to re-upload")).toBe(false);
  click("Try again");
  expect(await screen.findByText("Analyzing your clip")).toBeTruthy();
  expect(vi.mocked(api.createAiCoachClipJob).mock.calls[1]).toEqual([{ uploadId: "upload" }, "old-key"]);
  expect(api.createAiCoachClipUpload).not.toHaveBeenCalled();
});

it("keeps the selected file and upload grant when a replacement for a failed transfer is invalid", async () => {
  vi.mocked(uploadAiCoachClip).mockRejectedValueOnce(new Error("network"));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  await screen.findByText("We couldn't upload your clip.");
  select(new File(["text"], "clip.txt", { type: "text/plain" }));
  expect(await screen.findByText("Choose a supported video file.")).toBeTruthy();
  expect(screen.getByText("serve.mp4")).toBeTruthy();
  click("Try again");
  expect(await screen.findByText("Analyzing your clip")).toBeTruthy();
  expect(api.createAiCoachClipUpload).toHaveBeenCalledOnce();
});

it("blocks retry until a replacement clip's duration is checked", async () => {
  vi.mocked(uploadAiCoachClip).mockRejectedValueOnce(new Error("network"));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  await screen.findByText("We couldn't upload your clip.");
  let finish!: (durationMs: number) => void;
  vi.mocked(readClipDuration).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  select(new File(["next"], "volley.mp4", { type: "video/mp4" }));
  expect(screen.getByText("Checking duration…")).toBeTruthy();
  expect(disabled("Try again")).toBe(true);
  click("Try again");
  expect(uploadAiCoachClip).toHaveBeenCalledOnce();
  await act(async () => { finish(3_000); });
  expect(screen.getByText("volley.mp4")).toBeTruthy();
  click("Upload clip");
  expect(await screen.findByText("Analyzing your clip")).toBeTruthy();
  expect(vi.mocked(uploadAiCoachClip).mock.calls[1]![1]).toHaveProperty("name", "volley.mp4");
});

it("drops a replacement still being checked when a delete dialog opens, and re-enables retry", async () => {
  vi.mocked(uploadAiCoachClip).mockRejectedValueOnce(new Error("network"));
  render(<AiCoach policy={policy} />);
  select();
  await screen.findByText("2 seconds");
  click("Upload clip");
  await screen.findByText("We couldn't upload your clip.");
  let finish!: (durationMs: number) => void;
  vi.mocked(readClipDuration).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  select(new File(["next"], "volley.mp4", { type: "video/mp4" }));
  click("Delete clip");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Go back" }));
  await act(async () => { finish(3_000); });
  expect(screen.queryByText("volley.mp4")).toBeNull();
  expect(screen.queryByText("Checking duration…")).toBeNull();
  expect(disabled("Try again")).toBe(false);
});
