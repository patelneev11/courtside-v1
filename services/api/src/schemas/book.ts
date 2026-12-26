import { z } from "zod";
import { timestamp } from "./profile.js";

const reference = z.string().min(1);
export const entityId = z.uuid().transform((value) => value.toLowerCase());
export const idempotencyKey = z.string().min(1).max(255);
export const joinClassInput = z.strictObject({ code: reference });
export const bookingInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("court"), clubId: entityId, slotRef: reference }),
  z.strictObject({
    kind: z.literal("lesson"), coachUserId: entityId, startsAt: timestamp, endsAt: timestamp, slotRef: reference.optional(),
  }),
  z.strictObject({ kind: z.literal("class"), classId: entityId }),
]).refine((input) => input.kind !== "lesson" || Date.parse(input.endsAt) > Date.parse(input.startsAt));
