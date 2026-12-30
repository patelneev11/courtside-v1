import type { Metadata } from "next";
import { GoogleLinkSettings } from "@/components/GoogleLinkSettings";
import { safeGoogleReturnTo } from "@/lib/auth";

export const metadata: Metadata = { title: "Account settings · Courtside" };

export default async function Page({ searchParams }: {
  searchParams: Promise<{ next?: string | string[]; error?: string | string[] }>;
}) {
  const { next, error } = await searchParams;
  return <GoogleLinkSettings returnTo={safeGoogleReturnTo(next) ?? "/profile"} alreadyLinked={error === "GOOGLE_ALREADY_LINKED"} />;
}
