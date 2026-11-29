import { createFileRoute } from "@tanstack/react-router";
import { RestoreScreen } from "@/features/databases/restore/restore-screen";

export const Route = createFileRoute("/_app/p/$project/e/$env/databases/$databaseId/restore")({
  component: function RestoreRoute() {
    const { project, env, databaseId } = Route.useParams();
    return <RestoreScreen projectSlug={project} envName={env} databaseId={databaseId} />;
  },
});
