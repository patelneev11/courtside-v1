import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { expect, it, vi } from "vitest";
import { PostgresCoachStore } from "../../src/db/postgres-coach-store.js";

function setup(code?: string, rowCount = 1) {
  let aborted = false;
  const query = vi.fn<(sql: string, params?: unknown[]) => Promise<unknown>>(async (sql) => {
    if (sql.startsWith("ROLLBACK")) aborted = false;
    if (aborted) throw new Error("Transaction is aborted");
    if (sql.startsWith("SELECT")) return { rows: [{ size_bytes: "42", content_type: "video/mp4" }] };
    if (sql.includes("upload_completed_at") && code) {
      aborted = true;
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
  return { complete, query, persist, remove, params: [clipId, grant, "ai-coach-clip:v1", 4000, 42] };
}

it("completes a video upload on migration 0005 after rolling back the undefined column error", async () => {
  const { complete, query, persist, remove, params } = setup("42703");
  await complete();
  expect(query.mock.calls.slice(2)).toEqual([
    ["SAVEPOINT complete_clip_upload"],
    [expect.stringContaining("upload_completed_at = clock_timestamp()"), params],
    ["ROLLBACK TO SAVEPOINT complete_clip_upload"],
    [expect.stringContaining("status = 'ready', duration_ms = $4, size_bytes = $5, expires_at = NULL\n"), params],
    ["COMMIT"],
  ]);
  expect(persist).toHaveBeenCalledTimes(1);
  expect(remove).not.toHaveBeenCalled();
});

it("does not retry an unrelated PostgreSQL error", async () => {
  const { complete, query, remove } = setup("42501");
  await expect(complete()).rejects.toMatchObject({ code: "42501" });
  expect(query.mock.calls.filter(([sql]) => sql.startsWith("UPDATE"))).toHaveLength(1);
  expect(remove).toHaveBeenCalledTimes(1);
});

it("removes the uploaded bytes if the fallback updates no clip", async () => {
  const { complete, query, remove } = setup("42703", 0);
  await expect(complete()).rejects.toMatchObject({ code: "CLIP_UPLOAD_NOT_FOUND" });
  expect(query.mock.lastCall).toEqual(["ROLLBACK"]);
  expect(remove).toHaveBeenCalledTimes(1);
});
