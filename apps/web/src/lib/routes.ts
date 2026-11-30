import type { ServiceScope } from "@/lib/scope";

// Typed link targets: one entry per route the app links to. Each `to` is a literal route path from the route tree
// (routeTree.gen.ts), so the router checks the path and its params at every <Link> and navigate call. Nothing here
// builds a path by concatenation, so no cast is needed. Routes without params are constants; the rest are builders
// that take the route params by name.

type EnvParams = { readonly project: string; readonly env: string };
export type ServiceParams = EnvParams & { readonly service: string };
export type DatabaseParams = EnvParams & { readonly databaseId: string };

// The route params of one service, from the scope the screen already resolved (names, not ids: URLs carry names).
export const serviceParams = (scope: ServiceScope): ServiceParams => ({
  project: scope.project.slug,
  env: scope.env.name,
  service: scope.service.name,
});

export const routes = {
  home: { to: "/" } as const,
  settings: { to: "/settings" } as const,
  projects: { to: "/projects" } as const,
  newProject: { to: "/projects/new" } as const,
  servers: { to: "/servers" } as const,
  server: (p: { readonly serverId: string }) => ({ to: "/servers/$serverId", params: p }) as const,
  activity: { to: "/activity" } as const,
  settingsStorage: { to: "/settings/storage" } as const,
  settingsMembers: { to: "/settings/members" } as const,
  settingsTokens: { to: "/settings/tokens" } as const,
  security: { to: "/account/security" } as const,
  device: { to: "/device", search: {} } as const,
  // `next` is where to go back after signing in; the login route keeps it same-origin (safeNext).
  login: (next: string) => ({ to: "/login", search: { next } }) as const,
  projectHome: (p: { readonly project: string }) => ({ to: "/p/$project", params: p }) as const,
  environments: (p: { readonly project: string }) =>
    ({ to: "/p/$project/environments", params: p }) as const,
  projectSecrets: (p: { readonly project: string }) =>
    ({ to: "/p/$project/secrets", params: p }) as const,
  envHome: (p: EnvParams) => ({ to: "/p/$project/e/$env", params: p }) as const,
  newService: (p: EnvParams) => ({ to: "/p/$project/e/$env/new-service", params: p }) as const,
  database: (p: DatabaseParams) =>
    ({ to: "/p/$project/e/$env/databases/$databaseId", params: p }) as const,
  databaseRestore: (p: DatabaseParams) =>
    ({ to: "/p/$project/e/$env/databases/$databaseId/restore", params: p }) as const,
  service: (p: ServiceParams) => ({ to: "/p/$project/e/$env/s/$service", params: p }) as const,
  serviceDomains: (p: ServiceParams) =>
    ({ to: "/p/$project/e/$env/s/$service/domains", params: p }) as const,
  serviceLogs: (p: ServiceParams) =>
    ({ to: "/p/$project/e/$env/s/$service/logs", params: p }) as const,
  serviceMetrics: (p: ServiceParams) =>
    ({ to: "/p/$project/e/$env/s/$service/metrics", params: p }) as const,
  serviceReleases: (p: ServiceParams) =>
    ({ to: "/p/$project/e/$env/s/$service/releases", params: p }) as const,
};

// Any target the app links to, for props that take a target from the caller (the shell's back link, the nav).
// A builder's result is the target; a constant is the target itself.
type TargetOf<T> = T extends (...args: never[]) => infer R ? R : T;
export type LinkTarget = TargetOf<(typeof routes)[keyof typeof routes]>;
