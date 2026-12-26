import { Profile } from "@/components/Profile";

export default async function Page({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  return <Profile plans={(await searchParams).view === "plans"} />;
}
