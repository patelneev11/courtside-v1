import { isIP } from "node:net";
import { IntegrationError } from "../resilience.js";
import type { ClubAdapter } from "./types.js";

function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;

  const family = isIP(host);
  if (family === 4) {
    const [first = 0, second = 0] = host.split(".").map(Number);
    return first === 0 || first === 10 || first === 127
      || (first === 169 && second === 254)
      || (first === 172 && second >= 16 && second <= 31)
      || (first === 192 && second === 168)
      || (first === 100 && second >= 64 && second <= 127);
  }
  return family === 6
    && (host === "::" || host === "::1" || /^(?:f[cd]|fe[89ab])/.test(host) || host.startsWith("::ffff:"));
}

export function createDeepLinkClubAdapter(
  { clubId, deepLinkUrl }: { clubId: string; deepLinkUrl: string },
): ClubAdapter {
  const url = URL.parse(deepLinkUrl);
  if (!url || url.protocol !== "https:" || url.username || url.password || isLocalHost(url.hostname)) {
    throw new IntegrationError({
      code: "invalid_deep_link_url",
      provider: "deep_link",
      userMessage: "The club booking link must be a public HTTPS URL without credentials.",
    });
  }
  return {
    clubId,
    provider: "deep_link",
    capabilities: { holds: false, cancellations: false, webhooks: false, bookable: false },
    async getAvailability() {
      return { status: "deep_link", deepLinkUrl: url.toString(), collectsPayment: false, providesConfirmation: false };
    },
    async hold() {
      return { status: "unsupported" };
    },
    async releaseHold() {
      return { status: "unsupported" };
    },
    async book() {
      return { status: "unsupported" };
    },
    async cancel() {
      return { status: "unsupported" };
    },
    async reconcileOperation() {
      return { status: "unsupported" };
    },
  };
}
