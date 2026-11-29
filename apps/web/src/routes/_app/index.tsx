import { createFileRoute } from "@tanstack/react-router";
import { DashboardScreen } from "@/features/dashboard/dashboard-screen";

// Dashboard (`/`, FR-031). Under `_app`: no session goes to /login first (FR-001).
export const Route = createFileRoute("/_app/")({ component: DashboardScreen });
