import { createFileRoute } from "@tanstack/react-router";
import { ProjectPage } from "@/features/projects/project-page";

// Project overview (S04 → S05 summary). The environment selector defaults to production (FR-021).
export const Route = createFileRoute("/_app/p/$project/")({
  component: ProjectOverviewRoute,
});

function ProjectOverviewRoute() {
  const { project } = Route.useParams();
  return <ProjectPage slug={project} section="overview" />;
}
