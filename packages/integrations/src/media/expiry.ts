export function grantTtlSeconds(ttlSeconds: number | undefined, maxSeconds: number): number {
  const requested = ttlSeconds === undefined || Number.isNaN(ttlSeconds) ? 300 : ttlSeconds;
  return Math.min(maxSeconds, Math.max(1, Math.floor(requested)));
}
