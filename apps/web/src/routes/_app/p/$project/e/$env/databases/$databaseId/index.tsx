import { createFileRoute } from "@tanstack/react-router";
import { DatabasePageScreen } from "@/features/databases/database-page-screen";

export const Route = createFileRoute("/_app/p/$project/e/$env/databases/$databaseId/")({
  component: function DatabaseRoute() {
    const { project, env, databaseId } = Route.useParams();
    return <DatabasePageScreen projectSlug={project} envName={env} databaseId={databaseId} />;
  },
});
