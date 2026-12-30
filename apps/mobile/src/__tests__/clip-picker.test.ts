import { copyAsync, deleteAsync } from "expo-file-system/legacy";
import { beforeEach, expect, it, vi } from "vitest";
import { pickClip } from "../screens/clip-picker.native";

const picked = vi.hoisted(() => ({ uri: "", type: "", size: 2_000 }));
vi.mock("expo-file-system", () => ({
  File: class {
    static pickFileAsync = async () => ({ uri: picked.uri });
    constructor(readonly uri: string) {}
    get name() { return this.uri.split("/").pop()!; }
    get type() { return picked.type; }
    get size() { return picked.size; }
    open() {
      if (!this.uri.startsWith("file:")) throw new Error("content URIs can't be opened");
      return { offset: 0, readBytes: (length: number) => new Uint8Array(length), close: () => {} };
    }
  },
}));
vi.mock("expo-file-system/legacy", () => ({ cacheDirectory: "file:///cache/", copyAsync: vi.fn(), deleteAsync: vi.fn(async () => undefined) }));

beforeEach(() => {
  picked.size = 2_000;
  vi.mocked(copyAsync).mockReset();
  vi.mocked(deleteAsync).mockClear();
});

it("reads an Android content URI through a cache copy named for its type", async () => {
  Object.assign(picked, { uri: "content://media/document/video%3A1000", type: "video/mp4" });
  const clip = (await pickClip(["video/mp4"], 5_000))!;
  expect(copyAsync).toHaveBeenCalledWith({ from: picked.uri, to: "file:///cache/clip.mp4" });
  expect(clip).toMatchObject({ name: "clip.mp4", type: "video/mp4", size: 2_000, body: { uri: "file:///cache/clip.mp4" } });
  expect(await clip.read(0, 4)).toHaveLength(4);
});

it("leaves a file URI where it is and doesn't copy a type it won't accept", async () => {
  Object.assign(picked, { uri: "file:///tmp/serve.mov", type: "video/quicktime" });
  expect(await pickClip(["video/mp4"], 5_000)).toMatchObject({ name: "serve.mov", body: { uri: picked.uri } });
  Object.assign(picked, { uri: "content://media/document/9", type: "application/pdf" });
  expect(await pickClip(["video/mp4"], 5_000)).toMatchObject({ type: "application/pdf" });
  expect(copyAsync).not.toHaveBeenCalled();
});

it("never copies an oversized content URI, and can discard the copy of a rejected one", async () => {
  Object.assign(picked, { uri: "content://media/document/1", type: "video/mp4", size: 5_001 });
  expect(await pickClip(["video/mp4"], 5_000)).toMatchObject({ size: 5_001, discard: undefined });
  expect(copyAsync).not.toHaveBeenCalled();
  picked.size = 5_000;
  const clip = (await pickClip(["video/mp4"], 5_000))!;
  vi.mocked(deleteAsync).mockClear();
  await clip.discard!();
  expect(deleteAsync).toHaveBeenCalledWith("file:///cache/clip.mp4", { idempotent: true });
});

it("removes a partly written copy when copying fails", async () => {
  Object.assign(picked, { uri: "content://media/document/2", type: "video/mp4" });
  vi.mocked(copyAsync).mockRejectedValueOnce(new Error("disk full"));
  await expect(pickClip(["video/mp4"], 5_000)).rejects.toThrow("disk full");
  expect(vi.mocked(deleteAsync).mock.calls.at(-1)![0]).toBe("file:///cache/clip.mp4");
});
