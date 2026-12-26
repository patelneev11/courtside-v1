import { CoachDetails } from "@/components/Coaches";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ city?: string; state?: string }> }) {
  const { city, state } = await searchParams;
  const filters = (typeof city === "string" || typeof state === "string") ?
    { city: typeof city === "string" ? city : "", state: typeof state === "string" ? state : "" } : undefined;
  return <CoachDetails id={(await params).id} filters={filters} />;
}
