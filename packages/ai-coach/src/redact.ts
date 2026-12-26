import { createHash } from 'node:crypto';

/** Identifies a queue message in events without repeating its body, which may hold personal data. */
export function describeMessage(body: string): { messageHash: string; byteLength: number } {
  return { messageHash: createHash('sha256').update(body).digest('hex'), byteLength: Buffer.byteLength(body) };
}

/** Error messages and stacks can quote user data, so only an identifier-like name and code are kept. */
export function describeError(error: unknown): { errorName: string; errorCode?: string } {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  const safe = (value: unknown) =>
    typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) ? value : undefined;
  return { errorName: safe(name) ?? 'Error', errorCode: safe(code) };
}
