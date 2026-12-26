import type { ClubAdapter } from "./types.js";

export function createDeepLinkClubAdapter(
  { clubId, deepLinkUrl }: { clubId: string; deepLinkUrl: string },
): ClubAdapter {
  const url = new URL(deepLinkUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new TypeError("Club booking URLs must use HTTP or HTTPS.");
  }
  return {
    clubId,
    provider: "deep_link",
    capabilities: { holds: false, cancellations: false, webhooks: false, bookable: false },
    async getAvailability() {
      return { status: "deep_link", deepLinkUrl, collectsPayment: false, providesConfirmation: false };
    },
    async hold() {
      return { status: "unsupported" };
    },
    async book() {
      return { status: "unsupported" };
    },
    async cancel() {
      return { status: "unsupported" };
    },
  };
}
