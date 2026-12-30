import type { Metadata } from "next";
import { GoogleComplete } from "@/components/GoogleComplete";

export const metadata: Metadata = { title: "Finish creating your account · Courtside" };

export default async function Page({ searchParams }: {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const { returnTo } = await searchParams;
  return <GoogleComplete returnTo={returnTo} termsVersion={process.env.NEXT_PUBLIC_TERMS_VERSION ?? "v1"} />;
}
