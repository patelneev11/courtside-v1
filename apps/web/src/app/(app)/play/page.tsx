import { Play } from "@/components/Play";

export default async function Page({ searchParams }: { searchParams: Promise<{ league?: string; tab?: string }> }) {
  const { league, tab } = await searchParams;
  const initialLeagueId = typeof league === "string" ? league : undefined;
  const initialTab = !initialLeagueId && tab === "challenges" ? "challenges" : "leagues";
  return <Play key={initialLeagueId ?? initialTab} initialLeagueId={initialLeagueId} initialTab={initialTab} />;
}
