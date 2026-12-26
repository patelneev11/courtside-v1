// Generated from docs/api/openapi.yaml. Do not edit.
export type Health = { "status": "ok" };
export type SignupInput = { "email": string; "password": string; "role": "player" | "coach"; "dateOfBirth": string; "name"?: string };
export type Account = { "id": string; "email": string; "emailVerified": string | null; "roles": Array<Role>; "name": string | null; "image": string | null; "isMinor": boolean; "createdAt": string; "updatedAt": string };
export type LoginInput = { "email": string; "password": string; "transport": "cookie" | "bearer" };
export type LoginResult = CookieLogin | BearerLogin;
export type AuthSessionResponse = { "account": Account; "expiresAt": string; "csrfToken": string | null };
export type AccountUpdate = { "name"?: string | null; "image"?: string | null };
export type PlayerProfile = { "userId": string; "displayName": string | null; "selfReportedUtr": number | null; "selfReportedNtrp": number | null; "dominantHand": "right" | "left" | "ambidextrous" | null; "backhandStyle": "one_handed" | "two_handed" | null; "preferredSurface": "hard" | "clay" | "grass" | "indoor" | "any" | null; "homeCity": string | null; "homeState": string | null; "homeZip": string | null; "homeRadiusMiles": number | null; "courtsideRating": number; "ratingConfidence": "provisional" | "established"; "subscriptionTier": PlayerTier; "createdAt": string; "updatedAt": string };
export type PlayerProfileInput = { "displayName"?: string | null; "selfReportedUtr"?: number | null; "selfReportedNtrp"?: number | null; "dominantHand"?: "right" | "left" | "ambidextrous" | null; "backhandStyle"?: "one_handed" | "two_handed" | null; "preferredSurface"?: "hard" | "clay" | "grass" | "indoor" | "any" | null; "homeCity"?: string | null; "homeState"?: string | null; "homeZip"?: string | null; "homeRadiusMiles"?: number | null; "provisionalSkillBand"?: ProvisionalSkillBand };
export type CoachProfile = { "userId": string; "displayName": string | null; "bio": string | null; "certifications": Array<string>; "playingBackground": string | null; "hourlyRateCents": number | null; "homeCity": string | null; "homeState": string | null; "isPublic": boolean; "subscriptionTier": CoachTier; "stripeConnectAccountId"?: string | null; "createdAt": string; "updatedAt": string };
export type CoachProfileInput = { "displayName"?: string | null; "bio"?: string | null; "certifications"?: Array<string>; "playingBackground"?: string | null; "hourlyRateCents"?: number | null; "homeCity"?: string | null; "homeState"?: string | null; "isPublic"?: boolean };
export type CoachPage = { "items": Array<PublicCoachProfile>; "nextCursor": string | null };
export type PublicCoachProfile = { "userId": string; "displayName": string | null; "bio": string | null; "certifications": Array<string>; "playingBackground": string | null; "hourlyRateCents": number | null; "homeCity": string | null; "homeState": string | null };
export type CoachAvailabilitySlot = { "slotRef": string; "startsAt": string; "endsAt": string; "durationMinutes": number; "priceCents": number; "currency": Currency; "bookable": true };
export type Timezone = string;
export type Entitlements = { "playerMembership": PlayerMembership | null; "coachMembership": CoachMembership | null; "grantedEntitlements": Array<string> };
export type ClubPage = { "items": Array<Club>; "nextCursor": string | null };
export type AvailabilityPage = { "items": Array<CourtSlot>; "nextCursor": string | null };
export type ClassPage = { "items": Array<ClassSession>; "nextCursor": string | null };
export type JoinClassInput = { "code": string };
export type Booking = { "id": string; "item": CreateBookingInput; "status": "pending" | "confirmed" | "cancellation_pending" | "cancelled" | "failed"; "startsAt": string; "endsAt": string; "timezone": Timezone; "pricing": BookingPricing; "paymentState": "not_required" | "requires_action" | "processing" | "succeeded" | "failed" | "canceled" | "refunded"; "failureReason": "payment_declined" | "card_expired" | "payment_requires_action_timeout" | "provider_rejected" | "hold_expired" | "internal_error" | null; "retryable": boolean; "paymentAction": StripePaymentAction | null; "createdAt": string; "updatedAt": string };
export type CreateBookingInput = CourtBookingInput | LessonBookingInput | ClassBookingInput;
export type BookingPage = { "items": Array<Booking>; "nextCursor": string | null };
export type ErrorResponse = { "error": { "code": string; "message": string; "details": Record<string, unknown>; "requestId": string } };
export type Role = "player" | "coach" | "admin";
export type CookieLogin = { "transport": "cookie"; "session": (AuthSessionResponse) & ({ "csrfToken"?: string }) };
export type BearerLogin = { "transport": "bearer"; "session": AuthSessionResponse; "accessToken": string };
export type PlayerTier = "qualis" | "masters" | "grand_slam";
export type ProvisionalSkillBand = "3.0" | "3.5" | "4.0" | "4.5";
export type CoachTier = "starter_coach" | "tour_pro_coach";
export type Currency = string;
export type PlayerMembership = { "tier": PlayerTier; "billing": MembershipBilling };
export type CoachMembership = { "tier": CoachTier; "billing": MembershipBilling };
export type Club = { "id": string; "name": string; "city": string; "state": string; "timezone": Timezone; "bookingMode": "integrated" | "external_link"; "capabilities": ClubCapabilities; "externalBookingUrl": string | null };
export type CourtSlot = { "slotRef": string; "courtName": string; "startsAt": string; "endsAt": string; "timezone": Timezone; "currency": Currency; "priceCents": number };
export type ClassSession = { "id": string; "coachUserId": string; "name": string; "startsAt": string; "endsAt": string; "timezone": Timezone; "currency": Currency; "priceCents": number };
export type BookingPricing = { "currency": Currency; "subtotalCents": number; "feeCents": number; "totalCents": number };
export type StripePaymentAction = { "clientSecret": string };
export type CourtBookingInput = { "kind": "court"; "clubId": string; "slotRef": string };
export type LessonBookingInput = { "kind": "lesson"; "coachUserId": string; "slotRef"?: string; "startsAt": string; "endsAt": string };
export type ClassBookingInput = { "kind": "class"; "classId": string };
export type MembershipBilling = { "provider": "stripe_billing" | "apple_app_store" | "google_play" | null; "trialEndsAt": string | null };
export type ClubCapabilities = { "supportsHold": boolean; "supportsCancel": boolean; "supportsWebhooks": boolean };

export type SessionOptions = { token?: string };

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: ErrorResponse["error"]["details"],
    readonly requestId?: string,
  ) {
    super(message);
  }
}

export function createClient(baseUrl: string, fetcher: typeof fetch = fetch) {
  async function request<T>(
    path: string, method: string, body?: unknown, options?: SessionOptions, operationHeaders?: Record<string, unknown>,
    query?: Record<string, string | number | boolean>,
  ): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (options?.token) headers.set("Authorization", "Bearer " + options.token);
    for (const [name, value] of Object.entries(operationHeaders ?? {})) {
      if (value !== undefined) headers.set(name, String(value));
    }
    const bearer = options?.token || (body && typeof body === "object" && "transport" in body && body.transport === "bearer");
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) params.set(key, String(value));
    }
    const suffix = params.size ? "?" + params.toString() : "";
    const response = await fetcher(baseUrl.replace(/\/$/, "") + path + suffix, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      credentials: bearer ? "omit" : "same-origin",
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => null)) as ErrorResponse | null;
      throw new ApiClientError(response.status, error?.error?.code ?? "HTTP_ERROR",
        error?.error?.message ?? response.statusText, error?.error?.details, error?.error?.requestId);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  return {
    getHealth: () => request<Health>("/health", "GET"),
    signUp: (body: SignupInput) => request<Account>("/auth/signup", "POST", body),
    getLoginCsrfToken: () => request<{ "csrfToken": string }>("/auth/csrf", "GET"),
    logIn: (body: LoginInput, options?: { csrfToken?: string }) => request<LoginResult>("/auth/login", "POST", body, undefined, { "X-CSRF-Token": options?.csrfToken }),
    logOut: (options?: SessionOptions & { csrfToken?: string }) => request<void>("/auth/logout", "POST", undefined, options, { "X-CSRF-Token": options?.csrfToken }),
    getSession: (options?: SessionOptions) => request<AuthSessionResponse>("/auth/session", "GET", undefined, options),
    getMe: (options?: SessionOptions) => request<Account>("/me", "GET", undefined, options),
    updateMe: (body: AccountUpdate, options?: SessionOptions & { csrfToken?: string }) => request<Account>("/me", "PATCH", body, options, { "X-CSRF-Token": options?.csrfToken }),
    getMyPlayerProfile: (options?: SessionOptions) => request<PlayerProfile>("/profiles/player/me", "GET", undefined, options),
    putMyPlayerProfile: (body: PlayerProfileInput, options?: SessionOptions & { csrfToken?: string }) => request<PlayerProfile>("/profiles/player/me", "PUT", body, options, { "X-CSRF-Token": options?.csrfToken }),
    getMyCoachProfile: (options?: SessionOptions) => request<CoachProfile>("/profiles/coach/me", "GET", undefined, options),
    putMyCoachProfile: (body: CoachProfileInput, options?: SessionOptions & { csrfToken?: string }) => request<CoachProfile>("/profiles/coach/me", "PUT", body, options, { "X-CSRF-Token": options?.csrfToken }),
    listCoaches: (options?: SessionOptions & { query?: { city?: string; state?: string; cursor?: string; limit?: number } }) => request<CoachPage>("/coaches", "GET", undefined, options, undefined, options?.query),
    getCoach: (coachUserId: string, options?: SessionOptions) => request<PublicCoachProfile>(`/coaches/${encodeURIComponent(coachUserId)}`, "GET", undefined, options),
    listCoachAvailability: (coachUserId: string, options: SessionOptions & { query: { startsAt: string; endsAt: string; cursor?: string; limit?: number } }) => request<{ "items": Array<CoachAvailabilitySlot>; "timezone": Timezone; "nextCursor": string | null }>(`/coaches/${encodeURIComponent(coachUserId)}/availability`, "GET", undefined, options, undefined, options.query),
    getMyEntitlements: (options?: SessionOptions) => request<Entitlements>("/me/entitlements", "GET", undefined, options),
    listClubs: (options?: SessionOptions & { query?: { city?: string; state?: string; cursor?: string; limit?: number } }) => request<ClubPage>("/clubs", "GET", undefined, options, undefined, options?.query),
    getClubAvailability: (clubId: string, options: SessionOptions & { query: { startsAt: string; endsAt: string; cursor?: string; limit?: number } }) => request<AvailabilityPage>(`/clubs/${encodeURIComponent(clubId)}/availability`, "GET", undefined, options, undefined, options.query),
    listClasses: (options?: SessionOptions & { query?: { cursor?: string; limit?: number } }) => request<ClassPage>("/classes", "GET", undefined, options, undefined, options?.query),
    joinClassByCode: (body: JoinClassInput, options: SessionOptions & { csrfToken?: string; idempotencyKey: string }) => request<Booking>("/classes/join-by-code", "POST", body, options, { "X-CSRF-Token": options.csrfToken, "Idempotency-Key": options.idempotencyKey }),
    createBooking: (body: CreateBookingInput, options: SessionOptions & { csrfToken?: string; idempotencyKey: string }) => request<Booking>("/bookings", "POST", body, options, { "X-CSRF-Token": options.csrfToken, "Idempotency-Key": options.idempotencyKey }),
    listBookings: (options?: SessionOptions & { query?: { cursor?: string; limit?: number } }) => request<BookingPage>("/bookings", "GET", undefined, options, undefined, options?.query),
    getBooking: (bookingId: string, options?: SessionOptions) => request<Booking>(`/bookings/${encodeURIComponent(bookingId)}`, "GET", undefined, options),
    cancelBooking: (bookingId: string, options: SessionOptions & { csrfToken?: string; idempotencyKey: string }) => request<Booking>(`/bookings/${encodeURIComponent(bookingId)}/cancel`, "POST", undefined, options, { "X-CSRF-Token": options.csrfToken, "Idempotency-Key": options.idempotencyKey }),
  };
}
