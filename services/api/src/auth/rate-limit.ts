export type AuthRateLimitOptions = { perIp: number; perEmail: number; windowMs: number };

const defaults: AuthRateLimitOptions = { perIp: 20, perEmail: 5, windowMs: 60_000 };
const maxKeys = 10_000;

export function createAuthRateLimiter({ perIp, perEmail, windowMs } = defaults) {
  const attempts = new Map<string, number>();
  let resetsAt = 0;
  return (ip: string, email?: string) => {
    const now = Date.now();
    if (now >= resetsAt) {
      attempts.clear();
      resetsAt = now + windowMs;
    }
    const ipKey = `ip:${ip}`;
    const emailKey = email === undefined ? undefined : `email:${email}`;
    const ipCount = attempts.get(ipKey) ?? 0;
    const emailCount = emailKey === undefined ? 0 : attempts.get(emailKey) ?? 0;
    const retryAfter = Math.ceil((resetsAt - now) / 1000);
    if (ipCount >= perIp || attempts.size + Number(!ipCount) + Number(emailKey !== undefined && !emailCount) > maxKeys) {
      return retryAfter;
    }
    attempts.set(ipKey, ipCount + 1);
    if (emailKey !== undefined) {
      if (emailCount >= perEmail) return retryAfter;
      attempts.set(emailKey, emailCount + 1);
    }
    return 0;
  };
}
