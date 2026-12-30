import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { contentSecurityPolicy } from "./lib/content-security-policy";
import { approvedClipMediaOrigin } from "./lib/ai-coach";

function consentOrigin() {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_AI_COACH_CONSENT_NOTICE_URL ?? "");
    return url.protocol === "https:" && !url.username && !url.password ? [url.origin] : [];
  } catch {
    return [];
  }
}

export function proxy(request: NextRequest) {
  const nonce = randomBytes(16).toString("base64");
  const stripe = !!process.env.NEXT_PUBLIC_STRIPE_TEST_PUBLISHABLE_KEY?.startsWith("pk_test_");
  const mediaOrigin = approvedClipMediaOrigin();
  const policy = contentSecurityPolicy([
    `'nonce-${nonce}'`,
    ...(process.env.NODE_ENV === "development" ? ["'unsafe-eval'"] : []),
    ...(stripe ? ["https://js.stripe.com"] : []),
  ], {
    connect: [...consentOrigin(), ...(stripe ? ["https://api.stripe.com"] : [])],
    frames: stripe ? ["https://js.stripe.com", "https://hooks.stripe.com"] : [],
    media: mediaOrigin ? [mediaOrigin] : [],
  });
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: ["/((?!api/|_next/|.*\\..*).+)"],
};
