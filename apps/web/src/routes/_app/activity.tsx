import { createFileRoute } from "@tanstack/react-router";
import { ActivityScreen } from "@/features/activity/activity-screen";
import { useOrgId } from "@/lib/scope";

// Activity (FR-032): who did what, to which resource, with which result, over a period.
export const Route = createFileRoute("/_app/activity")({
  component: ActivityRoute,
});

function ActivityRoute() {
  const orgId = useOrgId();
  if (orgId === undefined) {
    return <p className="py-10 text-center text-body text-text-muted">Loading…</p>;
  }
  return <ActivityScreen orgId={orgId} />;
}
