import { Book } from "@/components/Book";

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; city?: string; state?: string }> }) {
  const { tab, city, state } = await searchParams;
  const initialTab = tab === "coaches" ? "Coaches" : "Courts";
  const coachFilters = (typeof city === "string" || typeof state === "string") ?
    { city: typeof city === "string" ? city : "", state: typeof state === "string" ? state : "" } : undefined;
  return <Book key={JSON.stringify([initialTab, coachFilters])} initialTab={initialTab} coachFilters={coachFilters} />;
}
