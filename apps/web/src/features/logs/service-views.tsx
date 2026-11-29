import { Link } from "@tanstack/react-router";
import { routes, serviceParams } from "@/lib/routes";
import type { ServiceScope } from "@/lib/scope";

// The Logs / Metrics switch of the service's "Logs and metrics" tab (S09). Two routes, one switch.
export function ServiceViewSwitch({
  scope,
  active,
}: {
  scope: ServiceScope;
  active: "logs" | "metrics";
}) {
  const cls = (on: boolean) =>
    on
      ? "rounded-control bg-fill-active px-3 py-1 text-small font-medium text-text no-underline"
      : "rounded-control px-3 py-1 text-small font-medium text-text-muted no-underline hover:bg-fill hover:text-text";
  return (
    <nav
      aria-label="Logs or metrics"
      className="flex gap-0.5 self-start rounded-control bg-fill-faint p-[3px]"
    >
      <Link
        {...routes.serviceLogs(serviceParams(scope))}
        aria-current={active === "logs" ? "page" : undefined}
        className={cls(active === "logs")}
      >
        Logs
      </Link>
      <Link
        {...routes.serviceMetrics(serviceParams(scope))}
        aria-current={active === "metrics" ? "page" : undefined}
        className={cls(active === "metrics")}
      >
        Metrics
      </Link>
    </nav>
  );
}
