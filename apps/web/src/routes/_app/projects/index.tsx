import { createFileRoute } from "@tanstack/react-router";
import { ProjectsScreen } from "@/features/projects/projects-screen";

// S04 Projects (FR-021). Under `_app`: no session goes to /login first (FR-001).
export const Route = createFileRoute("/_app/projects/")({ component: ProjectsScreen });
