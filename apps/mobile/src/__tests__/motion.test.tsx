import { cleanup, render, screen } from "@testing-library/react";
import { AccessibilityInfo, Platform, Text } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { useReducedMotion } from "../design/motion";

vi.mock("react-native", async (original) => {
  const actual = await original<typeof import("react-native")>();
  return { ...actual, Platform: { ...actual.Platform, OS: "ios" } };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Probe() {
  return <Text>{useReducedMotion() ? "still" : "moving"}</Text>;
}

it("holds still on native until the OS says motion is allowed, then remembers", async () => {
  expect(Platform.OS).toBe("ios");
  const answer = Promise.withResolvers<boolean>();
  vi.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockReturnValue(answer.promise);
  render(<Probe />);
  expect(screen.getByText("still")).toBeTruthy();
  answer.resolve(false);
  expect(await screen.findByText("moving")).toBeTruthy();
  cleanup();
  render(<Probe />);
  expect(screen.getByText("moving")).toBeTruthy();
});
