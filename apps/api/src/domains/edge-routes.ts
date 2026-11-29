// The edge source of a custom-domain renewal (T043, ADR-025). For one host it answers two questions: which edges serve it
// (the VMs of the host's organization with the edge role, state ready, and a contact within the presence limit), and which
// Caddy routes each of those edges loads (the service's port and health check, and the addresses of its replicas).
//
// caddy.reload replaces the whole config of an edge, so the routes cover every host of the organization that has a replica
// address, not only the renewed one: a reload for one host would drop the others. A host without an address serves nothing,
// so leaving it out drops nothing live. The renewed host itself must have a route, or the renewal is refused.
// The certificates follow the same rule: every reload loads the stored pairs of the organization (certificateHostsOf), so a reload
// for one host does not drop another host's certificate.
import { Conflict, certificateFileBase, EDGE_CERT_DIR } from "@scalia/contracts";
import type { DeliveryBundle } from "@scalia/delivery";
import { Clock, Context, Effect } from "effect";
import { edgeChallengePorts, edgeConfig } from "@/agent/edge-challenge";
import { AgentHub } from "@/agent/hub";
import { makeAgentTransport } from "@/agent/transport";
import type { AgentReply } from "@/databases/agent-restore-driver";
import type { ChallengeEntry, Edge } from "@/domains/acme";
import type { InstalledCertificate } from "@/domains/auto";
import { RenewalFailed } from "@/domains/renew";
import type { CertificateFiles, EdgeRoute, HealthSpec } from "@/network/caddy";
import type { Result } from "@/vms/drain";
import { classifyPresence } from "@/vms/presence";

export const EDGE_ROLE = "edge";
const READY = "ready";
// The Caddy admin socket the agent runs (apps/agent/src/exec/caddy.ts, CADDY_ADMIN_ADDRESS); the config names the same one.
export const EDGE_ADMIN_LISTEN = "unix//run/caddy/admin.sock";

// A VM as the edge source reads it. lastSeenAt is epoch milliseconds, null when the VM has never been heard from.
export type EdgeVm = {
  readonly id: string;
  readonly name: string;
  readonly roles: ReadonlyArray<string>;
  readonly state: string;
  readonly lastSeenAt: number | null;
  readonly deliveryPublicKey: string | null;
};

// One host of the organization with the upstream data of its service. ips are the replica addresses (replica.ip).
export type HostTarget = {
  readonly host: string;
  readonly serviceId: string;
  readonly port: number | null;
  readonly health: HealthSpec | null;
  readonly ips: ReadonlyArray<string>;
};

// The read port of the edge source. The Postgres adapter is domains/pg-edge-store.ts; tests pass a fake.
export type EdgeStoreShape = {
  // The organization that owns the custom domain of this host, or null when no domain has the host.
  readonly orgOf: (host: string) => Effect.Effect<string | null>;
  readonly vmsOf: (orgId: string) => Effect.Effect<ReadonlyArray<EdgeVm>>;
  readonly hostTargetsOf: (orgId: string) => Effect.Effect<ReadonlyArray<HostTarget>>;
  // The hosts of the organization whose certificate pair is stored and on its edges (pg-edge-store.ts certificateHostsOf), and
  // the platform's wildcard once it is stored (spec auto-subdomain).
  readonly certificateHostsOf: (orgId: string) => Effect.Effect<ReadonlyArray<string>>;
  // The organizations that own an edge VM: the platform's wildcard is installed on each one's edges (spec auto-subdomain).
  readonly edgeOrgs: Effect.Effect<ReadonlyArray<string>>;
  // Records the automatic host of an exposed service (spec auto-subdomain, FR-003) and answers it; null when the panel has no
  // base domain, the service is not exposed, or its name makes no valid host.
  readonly ensureAutoHost: (serviceId: string) => Effect.Effect<string | null>;
};

export class EdgeStore extends Context.Service<EdgeStore, EdgeStoreShape>()(
  "api/domains/EdgeStore",
) {}

// An edge the renewal plans for: heard from recently, and the key its certificate is sealed to (null until registration
// records it, which the install then refuses with its fix).
export type EdgeTarget = Edge & { readonly deliveryPublicKey: string | null };

export type EdgePlan = {
  readonly edges: ReadonlyArray<EdgeTarget>;
  readonly routes: ReadonlyArray<EdgeRoute>;
  // The stored certificate hosts of the organization: the pairs the edges hold before this renewal.
  readonly certificates: ReadonlyArray<string>;
};

const describeVm = (vm: EdgeVm): string =>
  `${vm.name} (${vm.id}, ${vm.lastSeenAt === null ? "never seen" : `last seen ${new Date(vm.lastSeenAt).toISOString()}`})`;

// Pure: the edge candidates (role and state) split by presence. A stale candidate is not planned for.
export const splitEdges = (vms: ReadonlyArray<EdgeVm>, now: number) => {
  const candidates = vms.filter((vm) => vm.roles.includes(EDGE_ROLE) && vm.state === READY);
  const reachable = candidates.filter(
    (vm) => classifyPresence({ lastSeenAt: vm.lastSeenAt, now }) === "reachable",
  );
  const stale = candidates.filter((vm) => !reachable.includes(vm));
  return { candidates, reachable, stale };
};

type RoutedTarget = HostTarget & { readonly port: number; readonly health: HealthSpec };

const isRouted = (target: HostTarget): target is RoutedTarget =>
  target.ips.length > 0 && target.port !== null && target.health !== null;

const toRoute = (target: RoutedTarget): EdgeRoute => ({
  host: target.host,
  upstreams: target.ips.map((ip) => ({ ip, port: target.port })),
  health: target.health,
  // ponytail: no per-service IP rules are stored yet, so a route carries none; ADR-033 scope rules are open (docs/debt.md).
  ipRules: [],
});

// Pure: the routes of every routed host, provided the renewed host is one of them. The refusal names what is missing.
export const routesFor = (
  host: string,
  targets: ReadonlyArray<HostTarget>,
): Result<ReadonlyArray<EdgeRoute>> => {
  const own = targets.find((target) => target.host === host);
  if (own === undefined)
    return {
      ok: false,
      cause: `no service is assigned to ${host}`,
      fix: "Assign the domain to a service with domain.add, then renew again",
    };
  if (own.ips.length === 0)
    return {
      ok: false,
      cause: `no replica of service ${own.serviceId} has an address recorded, so ${host} has no upstream`,
      fix: "Place a replica of the service on a worker VM so its address is recorded, then renew again",
    };
  if (own.port === null || own.health === null)
    return {
      ok: false,
      cause: `service ${own.serviceId} of ${host} has no port or health check`,
      fix: "Set the port and the health check of the service, then renew again",
    };
  return { ok: true, value: targets.filter(isRouted).map(toRoute) };
};

// The plan for one host: the edges that will be asked and the routes each loads. Every refusal names the missing thing.
export const planEdges = (host: string): Effect.Effect<EdgePlan, Conflict, EdgeStore> =>
  Effect.gen(function* () {
    const store = yield* EdgeStore;
    const orgId = yield* store.orgOf(host);
    if (orgId === null)
      return yield* new Conflict({
        cause: `no custom domain "${host}"`,
        fix: "Add the domain with domain.add before its certificate is renewed",
      });
    return yield* planOrg(orgId, host);
  });

// The plan for one organization's edges. With a host, that host must have a route (a renewal or a traffic shift for it); without
// one (the platform's wildcard install, spec auto-subdomain), the edges load every routed host of the organization.
export const planOrg = (
  orgId: string,
  host?: string,
): Effect.Effect<EdgePlan, Conflict, EdgeStore> =>
  Effect.gen(function* () {
    const store = yield* EdgeStore;
    const now = yield* Clock.currentTimeMillis;
    const { candidates, reachable, stale } = splitEdges(yield* store.vmsOf(orgId), now);
    if (candidates.length === 0)
      return yield* new Conflict({
        cause: `the organization has no edge VM in the ready state, so no edge can serve ${host ?? "its hosts"}`,
        fix: "Register a VM with the edge role and wait until it reports ready, then renew again",
      });
    if (reachable.length === 0)
      return yield* new Conflict({
        cause: `no edge VM has been heard from recently: ${stale.map(describeVm).join("; ")}`,
        fix: "Start the edge VMs named above and wait until their agents connect, then renew again",
      });
    const [targets, certificates] = yield* Effect.all(
      [store.hostTargetsOf(orgId), store.certificateHostsOf(orgId)],
      { concurrency: "unbounded" },
    );
    const routes: Result<ReadonlyArray<EdgeRoute>> =
      host === undefined
        ? { ok: true, value: targets.filter(isRouted).map(toRoute) }
        : routesFor(host, targets);
    if (!routes.ok) return yield* new Conflict({ cause: routes.cause, fix: routes.fix });
    if (stale.length > 0)
      yield* Effect.logWarning(
        `edge VMs not heard from are left out of the plan for ${host ?? `organization ${orgId}`}: ${stale.map(describeVm).join("; ")}`,
      );
    return {
      edges: reachable.map((vm) => ({
        id: vm.id,
        healthy: true,
        deliveryPublicKey: vm.deliveryPublicKey,
      })),
      routes: routes.value,
      certificates,
    };
  });

// The files Caddy loads a host's pair from (the config's load_files), at the paths the agent wrote them.
export const certificateFilesOf = (host: string): CertificateFiles => {
  const base = `${EDGE_CERT_DIR}/${certificateFileBase(host)}`;
  return { certificateFile: `${base}.crt`, keyFile: `${base}.key` };
};

// The load_files of a reload: one pair per host, each host once and in a fixed order, so the config is the same whichever
// order the store lists the hosts in. caddy.reload replaces the whole config, so every pair the edge holds goes in here.
export const certificateFilesFor = (
  hosts: ReadonlyArray<string>,
): ReadonlyArray<CertificateFiles> => [...new Set(hosts)].sort().map(certificateFilesOf);

// An agent's answer as the renewal's failure when the agent refused it. agent.result carries the agent's cause only, so the
// fix names the step: the agent's own fix text does not reach the panel.
const answered = (
  edgeId: string,
  step: string,
  fix: string,
  reply: AgentReply,
): Effect.Effect<void, Conflict> =>
  reply.ok
    ? Effect.void
    : Effect.fail(
        new Conflict({ cause: `edge ${edgeId} refused the ${step}: ${reply.cause}`, fix }),
      );

export type EdgeServices = {
  readonly store: EdgeStoreShape;
  readonly hub: AgentHub["Service"];
};

const toRenewalFailed = (error: Conflict) =>
  new RenewalFailed({ cause: error.cause, fix: error.fix });

// The renewal's edge ports for one host (acme-account-renewal.ts takes them). The store and the hub are given here, once,
// so the ports carry no requirements. Planning reads the store on each call: a few reads per edge, which is cheap at this scale.
export const edgeRenewalPorts = (host: string, services: EdgeServices) => {
  const served = <A>(effect: Effect.Effect<A, Conflict, EdgeStore | AgentHub>) =>
    effect.pipe(
      Effect.provideService(EdgeStore, services.store),
      Effect.provideService(AgentHub, services.hub),
    );
  const planned = planEdges(host).pipe(Effect.provideService(EdgeStore, services.store));
  // The challenge reloads carry the stored pairs too: a reload without them would drop every certificate of the edge. The host
  // being renewed is not among them while its pair is not stored yet, so the reload never names a file the edge lacks.
  const challenge = edgeChallengePorts({
    adminListen: EDGE_ADMIN_LISTEN,
    routesOf: () => planned.pipe(Effect.map((plan) => plan.routes)),
    certificatesOf: () =>
      planned.pipe(Effect.map((plan) => certificateFilesFor(plan.certificates))),
  });
  // The install on one edge (ADR-010, ADR-025): the agent opens the bundle and writes the pair (certificate.install), then the
  // edge's whole config is reloaded with load_files for that pair (caddy.reload). Both go to the edge's agent, in that order,
  // and a refusal of either fails the renewal. installOnEdges runs one of these per edge, all-or-nothing.
  // The reload loads the stored pairs of the organization and the pair just written: the host being installed is on the edge
  // from the install above, so it is loaded even when no pair is stored for it yet (a first install).
  const install = (edgeId: string, bundle: DeliveryBundle, certificate: InstalledCertificate) =>
    served(
      Effect.gen(function* () {
        const send = yield* makeAgentTransport(edgeId);
        yield* answered(
          edgeId,
          `certificate install of ${certificate.host}`,
          "Check the certificate and the edge's delivery key named above, then renew again",
          yield* send({
            op: "certificate.install",
            host: certificate.host,
            version: certificate.version,
            bundle,
          }),
        );
        const plan = yield* planned;
        const config = yield* edgeConfig({
          edgeId,
          adminListen: EDGE_ADMIN_LISTEN,
          routes: plan.routes,
          challenges: [],
          certificates: certificateFilesFor([...plan.certificates, certificate.host]),
        });
        yield* answered(
          edgeId,
          `caddy reload of ${certificate.host}`,
          "Fix the route of the host named above, then renew again",
          yield* send({ op: "caddy.reload", config }),
        );
      }),
    );
  return {
    edges: planned.pipe(
      Effect.map((plan) => plan.edges),
      Effect.mapError(toRenewalFailed),
    ),
    publish: (entries: ReadonlyArray<ChallengeEntry>) => served(challenge.publish(entries)),
    withdraw: (entries: ReadonlyArray<ChallengeEntry>) => served(challenge.withdraw(entries)),
    install,
  };
};
