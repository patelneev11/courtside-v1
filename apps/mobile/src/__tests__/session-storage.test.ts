import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { cookieSession } from "../api/client";
import { clearAccessToken, readAccessToken, storeAccessToken } from "../api/session-storage";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(), setItemAsync: vi.fn(), deleteItemAsync: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  vi.clearAllMocks();
});

it("remembers a web cookie session across module reloads without storing any token", async () => {
  vi.mocked(Platform).OS = "web";
  expect(await readAccessToken()).toBeNull();
  sessionStorage.setItem("courtside.session", "legacy-bearer");
  expect(await readAccessToken()).toBeNull();
  await storeAccessToken("web-session");
  vi.resetModules();
  const reloaded = await import("../api/session-storage");
  expect(await reloaded.readAccessToken()).toBe(cookieSession);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("web-session");
  await reloaded.clearAccessToken();
  expect(await reloaded.readAccessToken()).toBeNull();
  expect(sessionStorage.getItem("courtside.session")).toBeNull();
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
});

it("treats blocked browser storage as an unavailable session cache", async () => {
  vi.mocked(Platform).OS = "web";
  for (const storage of ["sessionStorage", "localStorage"] as const) {
    vi.spyOn(window, storage, "get").mockImplementation(() => {
      throw new DOMException("Storage is blocked", "SecurityError");
    });
  }
  await expect(readAccessToken()).resolves.toBeNull();
  await expect(storeAccessToken("web-session")).resolves.toBeUndefined();
  await expect(clearAccessToken()).resolves.toBeUndefined();
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
});

it("continues to use SecureStore on native", async () => {
  vi.mocked(Platform).OS = "ios";
  vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce("native-session");
  await storeAccessToken("native-session");
  expect(await readAccessToken()).toBe("native-session");
  await clearAccessToken();
  expect(SecureStore.setItemAsync).toHaveBeenCalledWith("courtside.session", "native-session");
  expect(SecureStore.getItemAsync).toHaveBeenCalledWith("courtside.session");
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith("courtside.session");
  expect(sessionStorage.getItem("courtside.session")).toBeNull();
});
