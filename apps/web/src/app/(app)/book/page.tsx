import { Book } from "@/components/Book";

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const { tab } = await searchParams;
  return <Book key={tab === "coaches" ? "Coaches" : "Courts"} initialTab={tab === "coaches" ? "Coaches" : "Courts"} />;
}
