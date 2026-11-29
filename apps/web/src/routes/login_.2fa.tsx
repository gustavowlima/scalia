import { createFileRoute } from "@tanstack/react-router";
import { TwoFactorScreen } from "@/features/auth/login-screen";
import { safeNext } from "@/lib/session";

// Second factor (S01, FR-002). Reached only after the password was accepted and the factor is pending.
export const Route = createFileRoute("/login_/2fa")({
  validateSearch: (search: Record<string, unknown>) => ({ next: safeNext(search.next) }),
  component: TwoFactorRoute,
});

function TwoFactorRoute() {
  const { next } = Route.useSearch();
  return <TwoFactorScreen next={next} />;
}
