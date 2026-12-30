import { z } from "zod";
import { challengeTypes } from "../scoring.js";
import { pageQuery } from "./activity.js";

export const challengeQuery = pageQuery.extend({
  scope: z.enum(["public", "city", "club", "court"]).optional(),
  type: z.enum(challengeTypes).optional(),
  window: z.enum(["weekly", "monthly", "custom"]).optional(),
  status: z.enum(["upcoming", "active", "ended"]).optional(),
});

export type ChallengeFilters = Omit<z.output<typeof challengeQuery>, "limit" | "cursor">;
