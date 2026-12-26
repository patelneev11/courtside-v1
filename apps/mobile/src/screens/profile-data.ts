import { ApiError, type SignUpRole } from "../api/auth";
import { getCoachProfile, getPlayerProfile, type CoachProfile, type PlayerProfile } from "../api/profiles";

export type OwnerProfile = PlayerProfile | CoachProfile;
export const sectionError = "We couldn't load this section. Try again.";
export const minorPrivacy = "Your profile is private by default and hidden from public directories because you’re under 18.";

export async function loadProfile(token: string, role: SignUpRole) {
  try {
    return await (role === "player" ? getPlayerProfile(token) : getCoachProfile(token));
  } catch (error) {
    if (error instanceof ApiError && error.code === "PROFILE_NOT_FOUND") return null;
    throw error;
  }
}
