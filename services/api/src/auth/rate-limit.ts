export type AuthRateLimitOptions = { perIp: number; perEmail: number; windowMs: number };

const defaults: AuthRateLimitOptions = { perIp: 20, perEmail: 5, windowMs: 60_000 };
const maxKeys = 10_000;

export function createAuthRateLimiter({ perIp, perEmail, windowMs } = defaults) {
  const attempts = new Map<string, number>();
  let resetsAt = 0;
  return (ip: string, email: string) => {
    const now = Date.now();
    if (now >= resetsAt) {
      attempts.clear();
      resetsAt = now + windowMs;
    }
    const ipKey = `ip:${ip}`;
    const emailKey = `email:${email}`;
    const ipCount = attempts.get(ipKey) ?? 0;
    const emailCount = attempts.get(emailKey) ?? 0;
    const retryAfter = Math.ceil((resetsAt - now) / 1000);
    if (ipCount >= perIp || attempts.size + Number(!ipCount) + Number(!emailCount) > maxKeys) return retryAfter;
    attempts.set(ipKey, ipCount + 1);
    if (emailCount >= perEmail) return retryAfter;
    attempts.set(emailKey, emailCount + 1);
    return 0;
  };
}
