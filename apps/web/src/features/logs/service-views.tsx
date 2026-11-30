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
  // The same box as the Segmented (28 px items on a 3 px rail), so it lines up with the period toggle and the fields.
  const cls = (on: boolean) =>
    on
      ? "inline-flex h-7 items-center rounded-control bg-raised px-3.5 text-small font-medium text-text no-underline shadow-[0_1px_2px_var(--color-shadow)]"
      : "inline-flex h-7 items-center rounded-control px-3.5 text-small font-medium text-text-2 no-underline hover:text-text";
  return (
    <nav
      aria-label="Logs or metrics"
      className="flex gap-0.5 self-start rounded-control bg-fill p-[3px]"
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
