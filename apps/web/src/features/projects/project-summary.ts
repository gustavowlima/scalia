import type { Environment, Release, Service } from "@scalia/contracts";
import type { ProjectState, StatusTone } from "@/components";

// What the project list shows for one project. Built from the project's environments, services and releases.
export type ProjectCard = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly envs: string;
  readonly summary: string;
  readonly state: ProjectState;
  readonly issue?: string;
};

export type ProjectOverview = {
  readonly envs: ReadonlyArray<typeof Environment.Type>;
  readonly services: ReadonlyArray<typeof Service.Type>;
  readonly releases: ReadonlyArray<typeof Release.Type>;
};

const RANK: Record<ProjectState, number> = { degraded: 0, deploying: 1, healthy: 2, idle: 3 };

// Problems first (DESIGN.md: lists group "Needs attention" on top): failing, deploying, healthy, nothing running.
export const orderProjects = <T extends { readonly slug: string; readonly state: ProjectState }>(
  projects: ReadonlyArray<T>,
): T[] =>
  [...projects].sort((a, b) => RANK[a.state] - RANK[b.state] || a.slug.localeCompare(b.slug));

// The current release of a service is the one with the highest number.
export const currentRelease = (
  serviceId: string,
  releases: ReadonlyArray<typeof Release.Type>,
): typeof Release.Type | undefined =>
  releases.filter((r) => r.serviceId === serviceId).sort((a, b) => b.number - a.number)[0];

export type Rollup = {
  readonly count: number;
  readonly healthy: number;
  readonly deploying: number;
  readonly failing: number;
};

// Counts the services by the state of their current release.
export const rollup = (
  services: ReadonlyArray<typeof Service.Type>,
  releases: ReadonlyArray<typeof Release.Type>,
): Rollup => {
  const statuses = services.map((s) => currentRelease(s.id, releases)?.status);
  return {
    count: services.length,
    healthy: statuses.filter((s) => s === "live").length,
    deploying: statuses.filter((s) => s === "pending" || s === "deploying").length,
    failing: statuses.filter((s) => s === "failed").length,
  };
};

// The four tiles of the project list (S04): every service of every project, by the state of its current release.
export const rollupOf = (overviews: ReadonlyArray<ProjectOverview>): Rollup =>
  overviews.reduce<Rollup>(
    (sum, o) => {
      const r = rollup(o.services, o.releases);
      return {
        count: sum.count + r.count,
        healthy: sum.healthy + r.healthy,
        deploying: sum.deploying + r.deploying,
        failing: sum.failing + r.failing,
      };
    },
    { count: 0, healthy: 0, deploying: 0, failing: 0 },
  );

export const stateOf = (r: Rollup): ProjectState =>
  r.failing > 0 ? "degraded" : r.deploying > 0 ? "deploying" : r.healthy > 0 ? "healthy" : "idle";

// The word and tone of one service's current release (S06 rows, FR-013 phases stay on S07).
export const serviceStatus = (
  release: typeof Release.Type | undefined,
): { tone: StatusTone; label: string } => {
  switch (release?.status) {
    case "live":
      return { tone: "success", label: "Healthy" };
    case "pending":
    case "deploying":
      return { tone: "primary", label: "Deploying" };
    case "failed":
      return { tone: "danger", label: "Health check failed" };
    default:
      return { tone: "muted", label: "No release" };
  }
};

export const pluralize = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const summarizeProject = (
  project: { readonly id: string; readonly slug: string; readonly name: string },
  overview: ProjectOverview,
): ProjectCard => {
  const r = rollup(overview.services, overview.releases);
  return {
    id: project.id,
    slug: project.slug,
    name: project.name,
    envs: overview.envs.map((e) => e.name).join(" · "),
    summary:
      r.count === 0
        ? "No services yet"
        : `${pluralize(r.count, "service", "services")} · ${r.healthy} healthy`,
    state: stateOf(r),
    ...(r.failing > 0 ? { issue: `${r.failing} failing` } : {}),
  };
};

// Two letters for the avatar: the first letter of the first two words of the slug, or the first two letters.
export const initialsOf = (slug: string): string => {
  const words = slug.split("-").filter(Boolean);
  const letters =
    words.length > 1 ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}` : slug.slice(0, 2);
  return letters.toUpperCase();
};

// The word and tone of a project or environment state (the same words the list rows use).
const STATE_STATUS: Record<ProjectState, { tone: StatusTone; label: string }> = {
  healthy: { tone: "success", label: "Healthy" },
  deploying: { tone: "primary", label: "Deploying" },
  degraded: { tone: "danger", label: "Failing" },
  idle: { tone: "muted", label: "Nothing running" },
};
export const stateStatus = (state: ProjectState) => STATE_STATUS[state];
