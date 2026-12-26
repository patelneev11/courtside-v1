import { cleanup, render } from "@testing-library/react";
import { AccessibilityInfo } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Alert, Input, Text } from "../ui/compat/native";

const announcements = vi.hoisted(() => ({ queued: vi.fn(), queueAvailable: true, platform: "ios" }));

vi.mock("react-native", async (importOriginal) => {
  const native = await importOriginal<typeof import("react-native")>();
  return {
    ...native,
    Platform: { ...native.Platform, get OS() { return announcements.platform; } },
    AccessibilityInfo: {
      ...native.AccessibilityInfo,
      announceForAccessibility: vi.fn(),
      get announceForAccessibilityWithOptions() { return announcements.queueAvailable ? announcements.queued : undefined; },
    },
  };
});

afterEach(() => {
  cleanup();
  announcements.queueAvailable = true;
  announcements.platform = "ios";
  vi.clearAllMocks();
});

describe("compatibility VoiceOver announcements", () => {
  it("queues new inline errors and urgent alerts on iOS without repeating unchanged copy", () => {
    const view = render(<Input label="Email" />);
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).not.toHaveBeenCalled();
    view.rerender(<Input label="Email" error="Enter your email." />);
    view.rerender(<Input label="Email" error="Enter your email." />);
    render(<Alert variant="warning"><Text>Check your connection.</Text></Alert>);
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledTimes(2);
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenNthCalledWith(1, "Enter your email.", { queue: true });
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenNthCalledWith(2, "Check your connection.", { queue: true });
    expect(AccessibilityInfo.announceForAccessibility).not.toHaveBeenCalled();
  });

  it("falls back for error alerts when the queue API is unavailable", () => {
    announcements.queueAvailable = false;
    render(<Alert variant="error">Try again.</Alert>);
    expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledExactlyOnceWith("Try again.");
  });

  it("leaves nonurgent alerts and other platforms to the live regions", () => {
    render(<Alert variant="success">Account created.</Alert>);
    announcements.platform = "android";
    render(<Input label="Email" error="Enter your email." />);
    render(<Alert variant="error">Try again.</Alert>);
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).not.toHaveBeenCalled();
    expect(AccessibilityInfo.announceForAccessibility).not.toHaveBeenCalled();
  });
});
