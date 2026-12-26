import { Bookings } from "@/components/Bookings";

export default async function Page({ searchParams }: { searchParams: Promise<{ booking?: string | string[] }> }) {
  const { booking } = await searchParams;
  return <Bookings initialId={typeof booking === "string" && booking ? booking : undefined} />;
}
