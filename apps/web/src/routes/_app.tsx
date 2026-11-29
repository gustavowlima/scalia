import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { getSession, sessionRedirect } from "@/lib/session";

// Every signed-in screen lives under this layout: no session → /login?next=…, no 2FA → security first (FR-001, FR-002).
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ location }) => {
    const target = sessionRedirect(await getSession(), location.href);
    if (target) throw redirect(target);
  },
  component: Outlet,
});
