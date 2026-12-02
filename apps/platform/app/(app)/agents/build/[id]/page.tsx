import { BuildPage } from "@/components/agent/build-progress";

export default function AgentBuildPage({ params }: { params: { id: string } }) {
  return <BuildPage id={params.id} />;
}
