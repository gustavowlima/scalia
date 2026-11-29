import type { Release } from "@scalia/contracts";
import type { StatusTone } from "@/components";
import { currentRelease, type ProjectOverview } from "@/features/projects/project-summary";
import type { ProjectEntry } from "@/features/projects/use-project-list";

// Rules of the Dashboard (FR-031): which services need attention and which deploys are recent. Pure, so the screen
// and its test read one answer.

export type ServiceRef = {
  readonly key: string;
  readonly serviceName: string;
  readonly projectName: string;
  readonly projectSlug: string;
  readonly envName: string;
  readonly release: typeof Release.Type;
};

// The latest release of each service, with the names a row needs.
const currentOf = (entry: ProjectEntry, overview: ProjectOverview): ServiceRef[] =>
  overview.services.flatMap((service) => {
    const release = currentRelease(service.id, overview.releases);
    if (release === undefined) return [];
    const env = overview.envs.find((e) => e.id === service.envId);
    return [
      {
        key: `${entry.project.id}:${service.id}`,
        serviceName: service.name,
        projectName: entry.project.name,
        projectSlug: entry.project.slug,
        envName: env?.name ?? "",
        release,
      },
    ];
  });

const currentRefs = (entries: ReadonlyArray<ProjectEntry>): ServiceRef[] =>
  entries.flatMap((entry) =>
    entry.overview === undefined ? [] : currentOf(entry, entry.overview),
  );

// Services whose current release failed its health check: each one is an open alert.
export const alertsOf = (entries: ReadonlyArray<ProjectEntry>): ServiceRef[] =>
  currentRefs(entries).filter((r) => r.release.status === "failed");

const DEPLOY_RANK: Record<string, number> = {
  pending: 0,
  deploying: 0,
  failed: 1,
  live: 2,
  superseded: 3,
};

// The newest deploy of each service, work in progress first. The release record has no timestamp yet, so the order
// inside one state is by release number.
export const recentDeploysOf = (entries: ReadonlyArray<ProjectEntry>): ServiceRef[] =>
  currentRefs(entries).sort(
    (a, b) =>
      (DEPLOY_RANK[a.release.status] ?? 9) - (DEPLOY_RANK[b.release.status] ?? 9) ||
      b.release.number - a.release.number,
  );

export const deployStatusOf = (status: string): { tone: StatusTone; label: string } => {
  switch (status) {
    case "live":
      return { tone: "success", label: "Live" };
    case "pending":
    case "deploying":
      return { tone: "primary", label: "Deploying" };
    case "failed":
      return { tone: "danger", label: "Failed" };
    default:
      return { tone: "muted", label: "Replaced" };
  }
};
