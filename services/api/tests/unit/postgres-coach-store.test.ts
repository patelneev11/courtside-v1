import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { expect, it, vi } from "vitest";
import { PostgresCoachStore } from "../../src/db/postgres-coach-store.js";

function setup(code?: string, rowCount = 1) {
  const query = vi.fn<(sql: string, params?: unknown[]) => Promise<unknown>>(async (sql) => {
    if (sql.startsWith("SELECT")) return { rows: [{ size_bytes: "42", content_type: "video/mp4" }] };
    if (sql.includes("upload_completed_at") && code) {
      throw Object.assign(new Error("Upload completion update failed"), { code });
    }
    return { rowCount };
  });
  const pool = { connect: async () => ({ query, release() {} }) } as unknown as Pool;
  const store = new PostgresCoachStore(pool, pool);
  const clipId = randomUUID();
  const grant = randomUUID();
  const persist = vi.fn(async () => {});
  const remove = vi.fn(async () => {});
  const complete = () => store.completeVideoUpload(
    `http://localhost/clips/${clipId}?grant=${grant}`,
    { sizeBytes: 42, durationMs: 4000, contentType: "video/mp4" }, persist, remove,
  );
  return { complete, query, remove };
}

it("removes the uploaded bytes without retrying an update error", async () => {
  const { complete, query, remove } = setup("42501");
  await expect(complete()).rejects.toMatchObject({ code: "42501" });
  expect(query.mock.calls.filter(([sql]) => sql.startsWith("UPDATE"))).toHaveLength(1);
  expect(remove).toHaveBeenCalledTimes(1);
});

it("removes the uploaded bytes if the update matches no clip", async () => {
  const { complete, query, remove } = setup(undefined, 0);
  await expect(complete()).rejects.toMatchObject({ code: "CLIP_UPLOAD_NOT_FOUND" });
  expect(query.mock.lastCall).toEqual(["ROLLBACK"]);
  expect(remove).toHaveBeenCalledTimes(1);
});
