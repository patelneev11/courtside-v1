import type { Metadata } from "next";
import { AuthForm } from "@/components/AuthForm";

export const metadata: Metadata = { title: "Sign in · Courtside" };

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<{ returnTo?: string | string[]; error?: string | string[] }>;
}) {
  const { returnTo, error } = await searchParams;
  return <AuthForm mode="sign-in" returnTo={returnTo} googleError={error} />;
}
