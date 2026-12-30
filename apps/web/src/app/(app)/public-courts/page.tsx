import type { Metadata } from "next";
import { PublicCourts } from "@/components/PublicCourts";

export const metadata: Metadata = { title: "Public Courts · Courtside" };

export default function Page() {
  return <PublicCourts />;
}
