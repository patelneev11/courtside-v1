import type { BookingTime, Club, CourtSlot, CreateBookingInput } from "../api/bookings";

export type CourtSelection = { club: Club; slot: CourtSlot };

export type BookingChoice =
  | { item: CreateBookingInput; title: string; time: BookingTime; description?: string; quote: { priceCents: number; currency: string } }
  | { item: { kind: "class-code"; code: string }; title: string };

export function courtChoice({ club, slot }: CourtSelection): BookingChoice {
  return {
    item: { kind: "court", clubId: club.id, slotRef: slot.slotRef },
    title: club.name, time: slot, description: [slot.courtName, club.city, club.state].join(", "), quote: slot,
  };
}

export function money(minorUnits: number, currency: string) {
  const fractionDigits = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(minorUnits / 10 ** fractionDigits);
}

export const courtTime = (date: string, timezone: string) =>
  new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: timezone }).format(new Date(date));

export const courtDate = (date: string, timezone: string) =>
  new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: timezone }).format(new Date(date));

export function today() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

export function dateWindow(date: string, timezone: string) {
  const day = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) return null;
  const hour = 3_600_000;
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23",
  });
  function midnight(utc: number) {
    let guess = utc;
    for (let attempt = 0; attempt < 3; attempt++) {
      const parts = Object.fromEntries(format.formatToParts(guess).map(({ type, value }) => [type, Number(value)]));
      const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
      if (local === utc) break;
      guess += utc - local;
    }
    return new Date(guess).toISOString();
  }
  return { startsAt: midnight(+day), endsAt: midnight(+day + 24 * hour) };
}

export function statusText(status: string, paymentState: string) {
  if (paymentState === "refunded") return "Refunded";
  switch (status) {
    case "confirmed": return "Confirmed";
    case "cancelled": return "Cancelled";
    case "cancellation_pending": return "Cancellation pending";
    case "failed": return "Failed";
    default: return "Pending";
  }
}
