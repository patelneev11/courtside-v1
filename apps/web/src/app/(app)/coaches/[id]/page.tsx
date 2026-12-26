import { CoachDetails } from "@/components/Coaches";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <CoachDetails id={(await params).id} />;
}
