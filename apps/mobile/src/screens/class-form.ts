import type { CreateCoachClassInput, Visibility } from "../api/coach";

export const emptyClass = {
  name: "", date: "", start: "", end: "", timezone: "", currency: "USD", price: "", capacity: "",
  venueName: "", venueAddress: "", venueCity: "", venueState: "", visibility: "invite_only" as Visibility,
};
export type ClassDraft = typeof emptyClass;
export type ClassErrors = Partial<Record<keyof ClassDraft, string>>;
export const classFields = Object.keys(emptyClass) as (keyof ClassDraft)[];

/** The instant of a wall-clock time in a time zone, or null when it doesn't exist. */
export function zonedInstant(date: string, time: string, timezone: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const wall = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(wall) || new Date(wall).toISOString().slice(0, 10) !== date) return null;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23",
    });
  } catch {
    return null;
  }
  const local = (instant: number) => {
    const parts = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  };
  let guess = wall;
  for (let attempt = 0; attempt < 3 && local(guess) !== wall; attempt++) guess += wall - local(guess);
  return local(guess) === wall ? new Date(guess).toISOString() : null;
}

function currencyDigits(currency: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return null;
  }
}

export function parseClass(draft: ClassDraft): { errors: ClassErrors; input?: CreateCoachClassInput } {
  const text = (key: keyof ClassDraft) => draft[key].trim();
  const errors: ClassErrors = {};
  const required = [
    ["venueName", "Enter the venue name."], ["venueAddress", "Enter the venue's published street address."],
    ["venueCity", "Enter the city."], ["venueState", "Enter the state."],
  ] as const;
  for (const [key, message] of required) if (!text(key)) errors[key] = message;
  if (!text("name") || text("name").length > 120) errors.name = "Enter a class name of 1 to 120 characters.";

  const timezone = text("timezone");
  let zoneValid = !!timezone;
  try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); } catch { zoneValid = false; }
  if (!zoneValid) errors.timezone = "Enter a time zone such as America/New_York.";
  const zone = zoneValid ? timezone : "UTC";
  if (!zonedInstant(text("date"), "12:00", "UTC")) errors.date = "Enter a date as YYYY-MM-DD.";
  const startsAt = zonedInstant(text("date"), text("start"), zone);
  const endsAt = zonedInstant(text("date"), text("end"), zone);
  if (!errors.date && !startsAt) errors.start = "Enter a start time as HH:MM, 24-hour.";
  if (!errors.date && !endsAt) errors.end = "Enter an end time as HH:MM, 24-hour.";
  if (startsAt && endsAt && endsAt <= startsAt) errors.end = "End time must be later than the start time.";

  const currency = text("currency").toUpperCase();
  const digits = /^[A-Z]{3}$/.test(currency) ? currencyDigits(currency) : null;
  if (digits === null) errors.currency = "Enter a 3-letter currency code.";
  const price = text("price").replace(",", ".");
  const pattern = digits ? new RegExp(`^\\d+(\\.\\d{1,${digits}})?$`) : /^\d+$/;
  const priceCents = Math.round(Number(price) * 10 ** (digits ?? 2));
  if (!pattern.test(price) || priceCents > 2_147_483_647) errors.price = "Enter a price of 0 or more.";
  const capacity = Number(text("capacity"));
  if (!/^\d+$/.test(text("capacity")) || capacity < 1 || capacity > 2_147_483_647) errors.capacity = "Enter a capacity of 1 or more.";

  if (Object.keys(errors).length) return { errors };
  return {
    errors,
    input: {
      name: text("name"), startsAt: startsAt!, endsAt: endsAt!, timezone, currency, priceCents, capacity,
      venue: { name: text("venueName"), address: text("venueAddress"), city: text("venueCity"), state: text("venueState") },
      visibility: draft.visibility,
    },
  };
}
