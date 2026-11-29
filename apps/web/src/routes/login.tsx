import { createFileRoute } from "@tanstack/react-router";
import { LoginScreen } from "@/features/auth/login-screen";
import { safeNext } from "@/lib/session";

// Sign in (S01, FR-001). `next` is where to go back after signing in; same origin only.
export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>) => ({ next: safeNext(search.next) }),
  component: LoginRoute,
});

function LoginRoute() {
  const { next } = Route.useSearch();
  return <LoginScreen next={next} />;
}
