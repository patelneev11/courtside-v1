import { AiCoach } from "@/components/AiCoach";
import { configuredClipPolicy } from "@/lib/ai-coach";

export default function Page() {
  return <AiCoach policy={configuredClipPolicy()} />;
}
