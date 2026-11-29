import { createFileRoute } from "@tanstack/react-router";
import { ProjectPage } from "@/features/projects/project-page";

// Environments of a project (S05).
export const Route = createFileRoute("/_app/p/$project/environments")({
  component: ProjectEnvironmentsRoute,
});

function ProjectEnvironmentsRoute() {
  const { project } = Route.useParams();
  return <ProjectPage slug={project} section="environments" />;
}
