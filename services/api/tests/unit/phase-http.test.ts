import { describe, expect, it, vi } from "vitest";
import { secondsToNextUtcMonth } from "../../src/ai-coach-routes.js";
import { MemoryActivityStore } from "../../src/db/activity-store.js";
import { mutations, noContent, paginator, type Context } from "../../src/phase-http.js";

describe("opaque keyset cursors", () => {
  it("continues after a removed boundary without accepting modified or rebound tokens", () => {
    const page = paginator("test-key");
    type Row = [number, string];
    const rows: Row[] = [[1, "a"], [2, "b"], [2, "c"], [3, "d"]];
    const sort = (row: Row) => row;
    const binding = ["player", "court-A"];
    const first = page(rows, sort, -1, binding, { limit: 2 });
    expect(first.items).toEqual([[3, "d"], [2, "b"]]);
    const cursor = first.nextCursor!;
    expect(page(rows.filter(([, id]) => id !== "b"), sort, -1, binding, { limit: 3, cursor })).toEqual({
      items: [[2, "c"], [1, "a"]], nextCursor: null,
    });
    expect(() => page(rows, sort, -1, ["player", "court-B"], { limit: 2, cursor })).toThrow("Invalid request");
    expect(() => page(rows, sort, -1, binding, { limit: 2, cursor: "a" + cursor })).toThrow("Invalid request");
    expect(page([], sort, 1, binding, { limit: 2 })).toEqual({ items: [], nextCursor: null });
  });
});

describe("quota Retry-After", () => {
  it("rounds up to the next UTC month across year and offset boundaries", () => {
    expect(secondsToNextUtcMonth(Date.parse("2025-12-31T23:59:59.501Z"))).toBe(1);
    expect(secondsToNextUtcMonth(Date.parse("2025-12-31T02:00:00+02:00"))).toBe(86_400);
  });
});

describe("write receipts", () => {
  it("preserves pending writes, evicts the oldest completed receipt, and expires receipts", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      const mutate = mutations(new MemoryActivityStore(1), () => 0);
      const context = {
        actor: { id: "player" }, request: { method: "PUT", headers: { "idempotency-key": "consent-1" } },
        url: new URL("https://example.test/api/v1/ai-coach/consent"),
      } as unknown as Context;
      let finish!: () => void;
      const completion = new Promise<typeof noContent>((resolve) => { finish = () => resolve(noContent); });
      const write = vi.fn(() => completion);
      const first = mutate(context, { version: "v1" }, write);
      await expect(mutate(context, { version: "v1" }, write)).rejects.toMatchObject({ code: "IDEMPOTENCY_IN_PROGRESS" });
      await expect(mutate(context, { version: "v2" }, write)).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
      const withKey = (key: string) => ({
        ...context, request: { ...context.request, headers: { "idempotency-key": key } },
      }) as unknown as Context;
      const another = withKey("consent-2");
      const otherWrite = vi.fn(() => noContent);
      await expect(mutate(another, null, otherWrite)).resolves.toEqual(noContent);
      await expect(mutate(context, { version: "v1" }, write)).rejects.toMatchObject({ code: "IDEMPOTENCY_IN_PROGRESS" });
      finish();
      await expect(first).resolves.toEqual(noContent);
      await expect(mutate(context, { version: "v1" }, write)).resolves.toEqual(noContent);
      expect(write).toHaveBeenCalledTimes(1);
      await expect(mutate(another, null, otherWrite)).resolves.toEqual(noContent);
      expect(otherWrite).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(86_402_000);
      await expect(mutate(another, null, otherWrite)).resolves.toEqual(noContent);
      expect(otherWrite).toHaveBeenCalledTimes(3);
    } finally {
      clock.mockRestore();
    }
  });
});
