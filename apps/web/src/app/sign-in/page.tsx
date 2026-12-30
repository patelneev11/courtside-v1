import type { Metadata } from "next";
import { AuthForm } from "@/components/AuthForm";

export const metadata: Metadata = { title: "Sign in · Courtside" };

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[]; returnTo?: string | string[]; error?: string | string[] }>;
}) {
  const { next, returnTo, error } = await searchParams;
  return <AuthForm mode="sign-in" returnTo={next ?? returnTo} googleError={error} />;
}
