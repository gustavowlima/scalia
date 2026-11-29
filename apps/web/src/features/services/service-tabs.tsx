import { Link } from "@tanstack/react-router";
import { routes, serviceParams } from "@/lib/routes";
import type { ServiceScope } from "@/lib/scope";

// The views of one service (screens.md §4): Overview, Releases, Logs and metrics. The current one is marked.
export function ServiceTabs({
  scope,
  current,
}: {
  scope: ServiceScope;
  current: "overview" | "releases";
}) {
  const params = serviceParams(scope);
  const tab = "rounded-control px-3 py-1 text-small font-medium no-underline";
  const active = `${tab} bg-fill-active text-text`;
  const idle = `${tab} text-text-muted hover:bg-fill hover:text-text`;
  return (
    <nav
      aria-label="Service views"
      className="flex gap-0.5 self-start rounded-control bg-fill-faint p-[3px]"
    >
      {current === "overview" ? (
        <span aria-current="page" className={active}>
          Overview
        </span>
      ) : (
        <Link {...routes.service(params)} className={idle}>
          Overview
        </Link>
      )}
      {current === "releases" ? (
        <span aria-current="page" className={active}>
          Releases
        </span>
      ) : (
        <Link {...routes.serviceReleases(params)} className={idle}>
          Releases
        </Link>
      )}
      <Link {...routes.serviceLogs(params)} className={idle}>
        Logs and metrics
      </Link>
    </nav>
  );
}
