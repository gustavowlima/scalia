import { createFileRoute } from "@tanstack/react-router";
import { ProjectPage } from "@/features/projects/project-page";

// Services of one environment (S06).
export const Route = createFileRoute("/_app/p/$project/e/$env/")({
  component: EnvServicesRoute,
});

function EnvServicesRoute() {
  const { project, env } = Route.useParams();
  return <ProjectPage slug={project} section="services" env={env} />;
}
