import { Play } from "@/components/Play";

export default async function Page({ searchParams }: { searchParams: Promise<{ league?: string }> }) {
  const { league } = await searchParams;
  return <Play initialLeagueId={typeof league === "string" ? league : undefined} />;
}
