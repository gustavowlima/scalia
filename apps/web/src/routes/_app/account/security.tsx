import { createFileRoute } from "@tanstack/react-router";
import { SecurityScreen } from "@/features/account/security-screen";

// Second factor and sessions (S03, FR-020). Reached first when the factor is missing (FR-002).
export const Route = createFileRoute("/_app/account/security")({
  component: SecurityScreen,
});
