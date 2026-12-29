import { Play } from "@/components/Play";

export default async function Page({ searchParams }: { searchParams: Promise<{ league?: string }> }) {
  const { league } = await searchParams;
  const initialLeagueId = typeof league === "string" ? league : undefined;
  return <Play key={initialLeagueId ?? "challenges"} initialLeagueId={initialLeagueId} initialTab={initialLeagueId ? "leagues" : "challenges"} />;
}
