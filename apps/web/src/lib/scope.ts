import type { Environment, Member, Project, Service } from "@scalia/contracts";
import { useQuery } from "@tanstack/react-query";
import { getSession } from "@/lib/session";
import type { Panel } from "@/rpc/client";
import { rpcQuery } from "@/rpc/query";

// URLs carry names (slugs); the panel answers ids. These hooks resolve one level at a time (org → project → env →
// service). A name the caller cannot see comes back as "missing", which screens show as "not found" (FR-047).

export type MemberRole = (typeof Member.Type)["role"];

// The roles a person can hold, in the order the role menus show them.
export const MEMBER_ROLES: ReadonlyArray<MemberRole> = [
  "owner",
  "admin",
  "deployer",
  "viewer",
  "secret-reader",
];

// The signed-in person, from the Better Auth session. Ids only; no token is read (FR-003).
// undefined while loading, null when signed out.
export const useSession = () =>
  useQuery({ queryKey: ["session"], queryFn: getSession, staleTime: 60_000 }).data;

export const useOrgId = (): string | undefined => {
  const session = useSession();
  return session?.session?.activeOrganizationId ?? undefined;
};

// The state of one resolution step: still loading, not visible to the caller, or found.
export type Resolved<T> =
  | { readonly status: "loading" }
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly value: T };

const byName = <T>(
  data: ReadonlyArray<T> | undefined,
  pick: (item: T) => boolean,
  enabled: boolean,
): Resolved<T> => {
  if (!enabled) return { status: "loading" };
  if (data === undefined) return { status: "loading" };
  const found = data.find(pick);
  return found === undefined ? { status: "missing" } : { status: "ok", value: found };
};

const useProjects = (orgId: string | undefined) =>
  useQuery({
    ...rpcQuery(["project.list", orgId], (panel: Panel) =>
      panel["project.list"]({ orgId: orgId ?? "" }),
    ),
    enabled: orgId !== undefined,
    retry: false,
  });

export const useEnvs = (projectId: string | undefined) =>
  useQuery({
    ...rpcQuery(["env.list", projectId], (panel: Panel) =>
      panel["env.list"]({ projectId: projectId ?? "" }),
    ),
    enabled: projectId !== undefined,
    retry: false,
  });

const useServices = (envId: string | undefined) =>
  useQuery({
    ...rpcQuery(["service.list", envId], (panel: Panel) =>
      panel["service.list"]({ envId: envId ?? "" }),
    ),
    enabled: envId !== undefined,
    retry: false,
  });

export type ServiceScope = {
  readonly orgId: string;
  readonly project: typeof Project.Type;
  readonly env: typeof Environment.Type;
  readonly service: typeof Service.Type;
};

// project slug → environment name → service name. Resolves every level even when a later one is missing.
export const useServiceScope = (
  projectSlug: string,
  envName: string,
  serviceName: string,
): Resolved<ServiceScope> => {
  const session = useSession();
  const orgId = useOrgId();
  const projects = useProjects(orgId);
  const project = byName(projects.data, (p) => p.slug === projectSlug, orgId !== undefined);
  const envs = useEnvs(project.status === "ok" ? project.value.id : undefined);
  const env = byName(envs.data, (e) => e.name === envName, project.status === "ok");
  const services = useServices(env.status === "ok" ? env.value.id : undefined);
  const service = byName(services.data, (s) => s.name === serviceName, env.status === "ok");

  if (session === undefined) return { status: "loading" };
  if (orgId === undefined) return { status: "missing" };
  if (project.status !== "ok")
    return project.status === "missing" ? project : { status: "loading" };
  if (env.status !== "ok") return env.status === "missing" ? env : { status: "loading" };
  if (service.status !== "ok")
    return service.status === "missing" ? service : { status: "loading" };
  return {
    status: "ok",
    value: { orgId, project: project.value, env: env.value, service: service.value },
  };
};

// The caller's effective role on a project: the highest of their project role and their organization role.
// Undefined means no entry (or still loading): screens treat it as "no write role" (FR-016, D-6).
const RANK: Record<MemberRole, number> = {
  "secret-reader": 0,
  viewer: 1,
  deployer: 2,
  admin: 3,
  owner: 4,
};

export const roleAtLeast = (role: MemberRole | undefined, min: MemberRole): boolean =>
  role !== undefined && RANK[role] >= RANK[min];

export const useMyRole = (orgId: string | undefined, projectId: string | undefined) => {
  const me = useSession()?.user.id;
  const org = useQuery({
    ...rpcQuery(["member.list", "org", orgId], (panel: Panel) =>
      panel["member.list"]({ scope: "org", id: orgId ?? "" }),
    ),
    enabled: orgId !== undefined,
    retry: false,
  });
  const project = useQuery({
    ...rpcQuery(["member.list", "project", projectId], (panel: Panel) =>
      panel["member.list"]({ scope: "project", id: projectId ?? "" }),
    ),
    enabled: projectId !== undefined,
    retry: false,
  });
  if (me === undefined) return undefined;
  const mine = [...(org.data ?? []), ...(project.data ?? [])].filter((m) => m.userId === me);
  return mine.reduce<MemberRole | undefined>(
    (best, m) => (best === undefined || RANK[m.role] > RANK[best] ? m.role : best),
    undefined,
  );
};
