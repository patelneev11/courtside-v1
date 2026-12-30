import type { Metadata } from "next";
import { PublicCourts } from "@/components/PublicCourts";

export const metadata: Metadata = { title: "Public Courts · Courtside" };

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const { q } = await searchParams;
  const query = typeof q === "string" ? q.slice(0, 120) : "";
  return <PublicCourts key={query} initialQuery={query} />;
}
