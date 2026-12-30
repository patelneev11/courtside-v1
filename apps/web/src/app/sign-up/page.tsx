import type { Metadata } from "next";
import { AuthForm } from "@/components/AuthForm";

export const metadata: Metadata = { title: "Create your account · Courtside" };

export default async function SignUpPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[]; returnTo?: string | string[] }>;
}) {
  const { next, returnTo } = await searchParams;
  return <AuthForm mode="sign-up" returnTo={next ?? returnTo} />;
}
