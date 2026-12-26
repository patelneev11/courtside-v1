import { createDeepLinkClubAdapter } from "./deep-link.js";
import { createFakeClubAdapter } from "./fake-adapter.js";

const apiClubFixtures = {
  courtreserve: { city: "new-york", clubTimeZone: "America/New_York", amountMinor: 3_500,
    capabilities: { holds: true, cancellations: true, webhooks: true } },
  playbypoint: { city: "los-angeles", clubTimeZone: "America/Los_Angeles", amountMinor: 4_250,
    capabilities: { holds: false, cancellations: true, webhooks: true } },
  club_automation: { city: "chicago", clubTimeZone: "America/Chicago", amountMinor: 2_995,
    capabilities: { holds: true, cancellations: false, webhooks: false } },
  rec: { city: "austin", clubTimeZone: "America/Chicago", amountMinor: 1_500,
    capabilities: { holds: false, cancellations: true, webhooks: false } },
};

export type PilotClubProvider = keyof typeof apiClubFixtures;

/** Synthetic inventory and capabilities, not claims about the real provider. */
export function createPilotApiClubFixture(
  provider: PilotClubProvider,
  faults: { ambiguousRequestIds?: readonly string[]; availabilityFault?: "outage" | "timeout" } = {},
) {
  const { city, clubTimeZone, amountMinor, capabilities } = apiClubFixtures[provider];
  const clubId = `pilot-${city}-${provider}`;
  return createFakeClubAdapter({
    ...faults, clubId, provider, capabilities,
    slots: [{
      slotRef: `${clubId}-slot-1`,
      startAt: "2030-07-12T18:00:00Z",
      endAt: "2030-07-12T19:00:00Z",
      clubTimeZone,
      quote: { currency: "USD", amountMinor },
    }],
  });
}

export function createPilotDeepLinkClubFixture(city: "new-york" | "los-angeles" | "chicago" | "austin") {
  return createDeepLinkClubAdapter({ clubId: `pilot-${city}-deep-link`, deepLinkUrl: `https://${city}.example.test/book` });
}
