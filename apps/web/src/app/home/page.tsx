import type { Metadata } from "next";
import { SignedInHome } from "@/components/SignedInHome";

export const metadata: Metadata = { title: "Your account · Courtside" };

export default function HomePage() {
  return <SignedInHome />;
}
