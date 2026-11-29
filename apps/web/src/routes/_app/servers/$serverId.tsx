import { createFileRoute } from "@tanstack/react-router";
import { ServerDetailScreen } from "@/features/servers/detail/server-detail-screen";

export const Route = createFileRoute("/_app/servers/$serverId")({
  component: function ServerRoute() {
    const { serverId } = Route.useParams();
    return <ServerDetailScreen serverId={serverId} />;
  },
});
