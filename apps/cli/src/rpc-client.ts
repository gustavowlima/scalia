import { domainTxtName, MemberSetRequest, PanelRpc } from "@scalia/contracts";
import { Duration, Effect, Schedule, Schema, Stream } from "effect";
import { type PanelClient, type PanelRequirements, PlatError } from "@/client";
import { callPanel, resolveOrgId } from "@/rpc-call";

type Panel<A> = Effect.Effect<A, PlatError, PanelRequirements>;

const orgCall = <A>(use: (orgId: string) => Panel<A>): Panel<A> =>
  resolveOrgId.pipe(Effect.flatMap(use));

// The CLI takes human names; the panel takes IDs. A name must match exactly one item of the list.
const pickOne = <T extends { readonly name: string }>(
  kind: string,
  name: string,
  items: ReadonlyArray<T>,
  listCommand: string,
): Effect.Effect<T, PlatError> => {
  const [first, ...rest] = items.filter((item) => item.name === name);
  if (first === undefined) {
    return Effect.fail(
      new PlatError({
        message: `no ${kind} named "${name}"`,
        cause: `The panel has no ${kind} with that name in this organization.`,
        fix: `Check the spelling with \`${listCommand}\`, then run the command again.`,
      }),
    );
  }
  if (rest.length > 0) {
    return Effect.fail(
      new PlatError({
        message: `${kind} name "${name}" is ambiguous`,
        cause: `${rest.length + 1} ${kind}s in this organization share that name, so the CLI cannot tell which one you mean.`,
        fix: `Rename the duplicates in the panel so each ${kind} name is unique, then run the command again.`,
      }),
    );
  }
  return Effect.succeed(first);
};

const SLUG_PATTERN = /^[a-z0-9-]{3,40}$/;

// The panel stores a slug next to the name; the CLI derives it from the name and refuses names that cannot become one.
const slugOf = (name: string): Effect.Effect<string, PlatError> => {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!SLUG_PATTERN.test(slug)) {
    return Effect.fail(
      new PlatError({
        message: `"${name}" cannot be used as a project name`,
        cause: `A project name becomes a slug of 3 to 40 lowercase letters, digits and dashes, and "${slug}" does not fit.`,
        fix: "Use a name with at least three letters or digits, and at most 40 characters once lowercased.",
      }),
    );
  }
  return Effect.succeed(slug);
};

// How often `scalia logs --follow` reads the window again.
const LOG_POLL = Duration.seconds(2);

const toProject = (project: { readonly name: string }) => ({ name: project.name });
const toEnvironment = (project: string, environment: { readonly name: string }) => ({
  project,
  name: environment.name,
});
const toStorage = (storage: {
  readonly name: string;
  readonly endpoint: string;
  readonly bucket: string;
}) => ({
  name: storage.name,
  endpoint: storage.endpoint,
  bucket: storage.bucket,
});
// The panel reports one state string; cordoned and maintenance are read from it. Assumed vocabulary, verify against the panel.
const toVm = (vm: {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly os?: { readonly id: string; readonly version: string; readonly kernel: string };
}) => ({
  id: vm.id,
  name: vm.name,
  status: vm.state,
  cordoned: vm.state === "cordoned",
  maintenance: vm.state === "maintenance",
  ...(vm.os === undefined
    ? {}
    : {
        os: `${[vm.os.id, vm.os.version].filter((part) => part !== "").join(" ")}, kernel ${vm.os.kernel}`,
      }),
});
const toAudit = (event: {
  readonly at: string;
  readonly actor: string;
  readonly action: string;
  readonly target: string;
}) => ({ at: event.at, actor: event.actor, action: event.action, target: event.target });

const projectsIn = (orgId: string) =>
  callPanel(PanelRpc, (client) => client["project.list"]({ orgId }));
const envsIn = (projectId: string) =>
  callPanel(PanelRpc, (client) => client["env.list"]({ projectId }));
const storagesIn = (orgId: string) =>
  callPanel(PanelRpc, (client) => client["storage.list"]({ orgId }));
const vmsIn = (orgId: string) => callPanel(PanelRpc, (client) => client["vm.list"]({ orgId }));

const projectNamed = (orgId: string, name: string) =>
  projectsIn(orgId).pipe(
    Effect.flatMap((items) => pickOne("project", name, items, "scalia project list")),
  );

// Runs a VM action on the VM the user named, after matching the name against the VM list.
const withVm = <A>(
  name: string,
  use: (vmId: string, vm: { readonly roles: ReadonlyArray<string> }) => Panel<A>,
): Panel<A> =>
  orgCall((orgId) =>
    vmsIn(orgId).pipe(
      Effect.flatMap((items) => pickOne("vm", name, items, "scalia vm list")),
      Effect.flatMap((found) => use(found.id, found)),
    ),
  );

// A service reference names the service the way the panel scopes it: <project>/<environment>/<service>. The CLI keeps no
// "current environment" state, so every service command carries its full reference.
type ServiceWire = {
  readonly id: string;
  readonly name: string;
  readonly port: number;
  readonly replicas: number;
};
type ResolvedService = {
  readonly project: string;
  readonly environment: string;
  readonly service: ServiceWire;
};

const badReference = (ref: string) =>
  new PlatError({
    message: `"${ref}" is not a service reference`,
    cause: "A service is named by its project, its environment and its own name.",
    fix: "Name the service as <project>/<environment>/<service>, for example web/production/api.",
  });

const withService = <A>(ref: string, use: (found: ResolvedService) => Panel<A>): Panel<A> =>
  orgCall((orgId) =>
    Effect.gen(function* () {
      const parts = ref.split("/");
      const [projectName, envName, serviceName] = parts;
      if (
        parts.length !== 3 ||
        projectName === undefined ||
        envName === undefined ||
        serviceName === undefined ||
        parts.some((part) => part === "")
      )
        return yield* Effect.fail(badReference(ref));
      const project = yield* projectNamed(orgId, projectName);
      const env = yield* envsIn(project.id).pipe(
        Effect.flatMap((items) =>
          pickOne("environment", envName, items, `scalia env list --project ${projectName}`),
        ),
      );
      const service = yield* callPanel(PanelRpc, (client) =>
        client["service.list"]({ envId: env.id }),
      ).pipe(
        Effect.flatMap((items) =>
          pickOne("service", serviceName, items, `scalia service list ${projectName}/${envName}`),
        ),
      );
      return yield* use({ project: projectName, environment: envName, service });
    }),
  );

// An image is deployed by digest only: <repository>@sha256:<64 hex>.
const DIGEST_IMAGE = /^(?<repository>[^@\s]+)@(?<digest>sha256:[0-9a-f]{64})$/;
const imageParts = (
  image: string,
): Panel<{ readonly repository: string; readonly digest: string }> => {
  const match = DIGEST_IMAGE.exec(image);
  const repository = match?.groups?.repository;
  const digest = match?.groups?.digest;
  return repository === undefined || digest === undefined
    ? Effect.fail(
        new PlatError({
          message: `"${image}" is not an image pinned by digest`,
          cause:
            "The panel deploys only images named by digest, so the release is exactly what was signed.",
          fix: "Pass the image as <repository>@sha256:<digest>, for example registry.example/app@sha256:…",
        }),
      )
    : Effect.succeed({ repository, digest });
};

const releaseImage = (release: { readonly imageDigest: string; readonly repository?: string }) =>
  release.repository === undefined
    ? release.imageDigest
    : `${release.repository}@${release.imageDigest}`;

const releasesOf = (serviceId: string) =>
  callPanel(PanelRpc, (client) => client["release.list"]({ serviceId }));

// A deploy or rollback answers with its operation; the release it made is the newest one listed after it.
const deploymentOf = (
  ref: string,
  serviceId: string,
  operation: { readonly id: string; readonly kind: string; readonly phase: string },
) =>
  releasesOf(serviceId).pipe(
    Effect.map((releases) => ({
      service: ref,
      release: releases.reduce((newest, release) => Math.max(newest, release.number), 0),
      phases: [{ name: operation.kind, status: operation.phase }],
      operationId: operation.id,
    })),
  );

// A rollout takes minutes; the watch ends when the operation does, so its limit is only a guard against a hung panel.
// deploy.start and deploy.rollback answer when their operation ends too, so they wait as long (bug deploy-promotion-interrupted:
// the 30 s default cut every longer deploy off).
const WATCH_TIMEOUT = Duration.minutes(30);

// <project>/<environment>, as status and the environment flags name it.
const withEnvironment = <A>(
  ref: string,
  use: (env: { readonly id: string; readonly name: string }) => Panel<A>,
): Panel<A> =>
  orgCall((orgId) =>
    Effect.gen(function* () {
      const [projectName, envName, ...rest] = ref.split("/");
      if (
        projectName === undefined ||
        envName === undefined ||
        rest.length > 0 ||
        projectName === "" ||
        envName === ""
      )
        return yield* Effect.fail(
          new PlatError({
            message: `"${ref}" is not an environment reference`,
            cause: "An environment is named by its project and its own name.",
            fix: "Name the environment as <project>/<environment>, for example web/production.",
          }),
        );
      const project = yield* projectNamed(orgId, projectName);
      const env = yield* envsIn(project.id).pipe(
        Effect.flatMap((items) =>
          pickOne("environment", envName, items, `scalia env list --project ${projectName}`),
        ),
      );
      return yield* use(env);
    }),
  );

const domainOf = (serviceId: string, host: string) =>
  callPanel(PanelRpc, (client) => client["domain.list"]({ serviceId })).pipe(
    Effect.flatMap((domains) => {
      const found = domains.find((domain) => domain.host === host);
      return found === undefined
        ? Effect.fail(
            new PlatError({
              message: `no domain ${host} on this service`,
              cause: "The service has no domain with that host.",
              fix: "Add it with `scalia domain add <host> --service <project>/<environment>/<service>`.",
            }),
          )
        : Effect.succeed(found);
    }),
  );

const domainStatusOf = (domain: {
  readonly host: string;
  readonly status: string;
  readonly certExpiresAt?: string | null;
}) => ({
  domain: domain.host,
  certificate: domain.status,
  expiresAt: domain.certExpiresAt ?? null,
});

// The chart series the CLI prints, each read as its latest value summed over the service's replicas.
const METRIC_UNITS = [
  ["cpu", "cores"],
  ["memory", "bytes"],
  ["restarts", "count"],
] as const;

// The scope of a secret command: the named service (delivered to its replicas), or the organization.
type SecretScope = { readonly scopeType: "org" | "service"; readonly scopeId: string };
const secretScope = (service: string | undefined): Panel<SecretScope> =>
  service === undefined
    ? orgCall((orgId) => Effect.succeed({ scopeType: "org" as const, scopeId: orgId }))
    : withService(service, (found) =>
        Effect.succeed({ scopeType: "service" as const, scopeId: found.service.id }),
      );

const ROLES = ["owner", "admin", "deployer", "viewer", "secret-reader"] as const;
const isRole = (role: string): role is (typeof ROLES)[number] =>
  (ROLES as ReadonlyArray<string>).includes(role);

// The panel's restore job is one status (its phases live on the restore's own record); the CLI shows that status.
const toRestore = (restore: {
  readonly id: string;
  readonly databaseId: string;
  readonly pointInTime: string;
  readonly status: string;
}) => ({
  id: restore.id,
  db: restore.databaseId,
  at: restore.pointInTime,
  status: restore.status,
  phases: [{ name: "restore", status: restore.status }],
});

const vmDetail = (vmId: string) =>
  callPanel(PanelRpc, (client) => client["vm.get"]({ vmId })).pipe(Effect.map(toVm));

export const panelClient: PanelClient = {
  createProject: ({ name }) =>
    orgCall((orgId) =>
      Effect.gen(function* () {
        const slug = yield* slugOf(name);
        const project = yield* callPanel(PanelRpc, (client) =>
          client["project.create"]({ orgId, name, slug }),
        );
        return toProject(project);
      }),
    ),
  listProjects: () =>
    orgCall((orgId) => projectsIn(orgId).pipe(Effect.map((items) => items.map(toProject)))),
  createEnvironment: ({ project, name }) =>
    orgCall((orgId) =>
      Effect.gen(function* () {
        const found = yield* projectNamed(orgId, project);
        const environment = yield* callPanel(PanelRpc, (client) =>
          client["env.create"]({ projectId: found.id, name, kind: "standard" }),
        );
        return toEnvironment(found.name, environment);
      }),
    ),
  listEnvironments: ({ project }) =>
    orgCall((orgId) =>
      Effect.gen(function* () {
        const found = yield* projectNamed(orgId, project);
        const items = yield* envsIn(found.id);
        return items.map((environment) => toEnvironment(found.name, environment));
      }),
    ),
  createService: ({
    project,
    environment,
    name,
    port,
    replicas,
    exposed,
    healthCheck,
    resourceClass,
    command,
    runUser,
    pidsLimit,
  }) =>
    withEnvironment(`${project}/${environment}`, (env) =>
      callPanel(PanelRpc, (client) =>
        client["service.create"]({
          envId: env.id,
          name,
          port,
          replicas,
          exposed,
          healthCheck,
          // Invariant: the command offers only the class names the contract lists (commands/deploy.ts).
          resourceClass: resourceClass as "nano" | "micro" | "small" | "medium" | "large",
          ...(command === undefined ? {} : { command: [...command] }),
          ...(runUser === undefined ? {} : { runUser }),
          ...(pidsLimit === undefined ? {} : { pidsLimit }),
          idempotencyKey: crypto.randomUUID(),
        }),
      ).pipe(
        Effect.map((created) => ({
          name: created.name,
          project,
          environment,
          image: null,
          replicas: created.replicas,
          port: created.port,
        })),
      ),
    ),
  getService: ({ name }) =>
    withService(name, ({ project, environment, service }) =>
      releasesOf(service.id).pipe(
        Effect.map((releases) => {
          const live = releases.find((release) => release.status === "live");
          return {
            name: service.name,
            project,
            environment,
            image: live === undefined ? null : releaseImage(live),
            replicas: service.replicas,
            port: service.port,
          };
        }),
      ),
    ),
  updateService: ({ name, replicas, port }) =>
    withService(name, ({ project, environment, service }) =>
      callPanel(PanelRpc, (client) =>
        client["service.update"]({
          serviceId: service.id,
          ...(replicas === undefined ? {} : { replicas }),
          ...(port === undefined ? {} : { port }),
          idempotencyKey: crypto.randomUUID(),
        }),
      ).pipe(
        Effect.map((updated) => ({
          name: updated.name,
          project,
          environment,
          image: null,
          replicas: updated.replicas,
          port: updated.port,
        })),
      ),
    ),
  deploy: ({ service: ref, image }) =>
    withService(ref, ({ service }) =>
      Effect.gen(function* () {
        const { repository, digest } = yield* imageParts(image);
        const operation = yield* callPanel(
          PanelRpc,
          (client) =>
            client["deploy.start"]({
              serviceId: service.id,
              imageDigest: digest,
              repository,
              idempotencyKey: crypto.randomUUID(),
            }),
          { timeout: WATCH_TIMEOUT },
        );
        return yield* deploymentOf(ref, service.id, operation);
      }),
    ),
  rollback: ({ service: ref, release }) =>
    withService(ref, ({ service }) =>
      callPanel(
        PanelRpc,
        (client) =>
          client["deploy.rollback"]({
            serviceId: service.id,
            releaseNumber: release,
            idempotencyKey: crypto.randomUUID(),
          }),
        { timeout: WATCH_TIMEOUT },
      ).pipe(Effect.flatMap((operation) => deploymentOf(ref, service.id, operation))),
    ),
  listReleases: ({ service: ref }) =>
    withService(ref, ({ service }) =>
      releasesOf(service.id).pipe(
        Effect.map((releases) =>
          [...releases]
            .sort((a, b) => b.number - a.number)
            .map((release) => ({
              release: release.number,
              image: releaseImage(release),
              status: release.status,
              createdAt: null,
            })),
        ),
      ),
    ),
  status: ({ env: ref }) =>
    withEnvironment(ref, (env) =>
      Effect.gen(function* () {
        const services = yield* callPanel(PanelRpc, (client) =>
          client["service.list"]({ envId: env.id }),
        );
        return yield* Effect.forEach(
          services,
          (service) =>
            releasesOf(service.id).pipe(
              Effect.map((releases) => {
                const live = releases.find((release) => release.status === "live");
                const newest = [...releases].sort((a, b) => b.number - a.number)[0];
                return {
                  name: service.name,
                  status: live !== undefined ? "live" : (newest?.status ?? "no release"),
                  release: (live ?? newest)?.number ?? null,
                };
              }),
            ),
          { concurrency: 4 },
        );
      }),
    ),
  followOperation: ({ operationId, onPhase }) =>
    callPanel(
      PanelRpc,
      (client) =>
        client["operation.watch"]({ operationId }).pipe(
          Stream.runFoldEffect(
            () => "pending",
            (_, event) =>
              onPhase(event.phase, event.step, event.error).pipe(Effect.as(event.phase)),
          ),
        ),
      { timeout: WATCH_TIMEOUT },
    ),
  // Without --follow, the window the panel holds; with it, the same read every LOG_POLL, printing only lines not printed yet
  // (each line is keyed by its replica and its sequence number in that replica, so a re-read never prints a line twice).
  streamLogs: ({ service: ref, follow, release, replica }) =>
    Stream.unwrap(
      withService(ref, ({ service }) => {
        const filters = {
          serviceId: service.id,
          ...(release === undefined ? {} : { releaseNumber: release }),
          ...(replica === undefined ? {} : { replicaId: replica }),
        };
        const seen = new Set<string>();
        const read = callPanel(PanelRpc, (client) => client["logs.query"](filters)).pipe(
          Effect.map((lines) =>
            lines.flatMap((line) => {
              const key = `${line.replicaId}:${line.seq ?? `${line.at}:${line.line}`}`;
              if (seen.has(key)) return [];
              seen.add(key);
              return [`${line.at} ${line.replicaId} ${line.line}`];
            }),
          ),
        );
        const once = Stream.fromIterableEffect(read);
        return Effect.succeed(
          follow
            ? Stream.concat(
                once,
                Stream.fromEffectSchedule(read, Schedule.spaced(LOG_POLL)).pipe(
                  Stream.flatMap((lines) => Stream.fromIterable(lines)),
                ),
              )
            : once,
        );
      }),
    ),
  metrics: ({ service: ref }) =>
    withService(ref, ({ service }) => {
      const to = new Date();
      const from = new Date(to.getTime() - 15 * 60_000);
      return Effect.forEach(METRIC_UNITS, ([series, unit]) =>
        callPanel(PanelRpc, (client) =>
          client["metrics.query"]({
            serviceId: service.id,
            series,
            from: from.toISOString(),
            to: to.toISOString(),
          }),
        ).pipe(
          Effect.map((points) => {
            const latest =
              points
                .map((point) => point.at)
                .sort()
                .at(-1) ?? "";
            const value = points
              .filter((point) => point.at === latest)
              .reduce((sum, point) => sum + point.value, 0);
            return { name: series, value, unit };
          }),
        ),
      );
    }),
  setSecret: ({ name, value, service }) =>
    secretScope(service).pipe(
      Effect.flatMap((scope) =>
        callPanel(PanelRpc, (client) =>
          client["secret.set"]({ ...scope, name, value, idempotencyKey: crypto.randomUUID() }),
        ),
      ),
      Effect.map((secret) => ({ name: secret.name, version: secret.version })),
    ),
  revealSecret: ({ name, service }) =>
    secretScope(service).pipe(
      Effect.flatMap((scope) =>
        callPanel(PanelRpc, (client) => client["secret.reveal"]({ ...scope, name })),
      ),
      Effect.map((secret) => ({ name: secret.name, value: secret.value })),
    ),
  listSecrets: ({ service }) =>
    secretScope(service).pipe(
      Effect.flatMap((scope) => callPanel(PanelRpc, (client) => client["secret.list"](scope))),
      Effect.map((secrets) =>
        secrets.map((secret) => ({ name: secret.name, version: secret.version })),
      ),
    ),
  deleteSecret: ({ name, service }) =>
    secretScope(service).pipe(
      Effect.flatMap((scope) =>
        callPanel(PanelRpc, (client) =>
          client["secret.delete"]({ ...scope, name, idempotencyKey: crypto.randomUUID() }),
        ),
      ),
      Effect.asVoid,
    ),
  connectStorage: ({ name, endpoint, bucket, region, credentialSecretName, objectLock, prefix }) =>
    orgCall((orgId) =>
      callPanel(PanelRpc, (client) =>
        client["storage.connect"]({
          orgId,
          name,
          endpoint,
          bucket,
          region,
          credentialSecretName,
          objectLock,
          ...(prefix === undefined ? {} : { prefix }),
          idempotencyKey: crypto.randomUUID(),
        }),
      ).pipe(Effect.map(toStorage)),
    ),
  listStorage: () =>
    orgCall((orgId) => storagesIn(orgId).pipe(Effect.map((items) => items.map(toStorage)))),
  removeStorage: ({ name }) =>
    orgCall((orgId) =>
      Effect.gen(function* () {
        const items = yield* storagesIn(orgId);
        const found = yield* pickOne("storage", name, items, "scalia storage list");
        yield* callPanel(PanelRpc, (client) => client["storage.remove"]({ storageId: found.id }));
      }),
    ),
  createDatabase: ({ env, version, sizeClass, storage }) =>
    orgCall((orgId) =>
      Effect.gen(function* () {
        const [projectName, envName, ...rest] = env.split("/");
        if (
          projectName === undefined ||
          envName === undefined ||
          rest.length > 0 ||
          projectName === "" ||
          envName === ""
        )
          return yield* Effect.fail(
            new PlatError({
              message: `"${env}" is not an environment reference`,
              cause: "A database belongs to one environment of one project.",
              fix: "Pass --env <project>/<environment>, for example web/production.",
            }),
          );
        const project = yield* projectNamed(orgId, projectName);
        const environment = yield* envsIn(project.id).pipe(
          Effect.flatMap((items) =>
            pickOne("environment", envName, items, `scalia env list --project ${projectName}`),
          ),
        );
        const storageId =
          storage === undefined
            ? undefined
            : (yield* storagesIn(orgId).pipe(
                Effect.flatMap((items) =>
                  pickOne("storage", storage, items, "scalia storage list"),
                ),
              )).id;
        const created = yield* callPanel(PanelRpc, (client) =>
          client["database.create"]({
            envId: environment.id,
            version,
            sizeClass,
            ...(storageId === undefined ? {} : { storageId }),
            idempotencyKey: crypto.randomUUID(),
          }),
        );
        return { id: created.id, name: created.id, status: created.status, tunnelEnabled: false };
      }),
    ),
  // database.get has no tunnel switch; the environment's database list carries it.
  getDatabase: ({ id }) =>
    Effect.gen(function* () {
      const found = yield* callPanel(PanelRpc, (client) =>
        client["database.get"]({ databaseId: id }),
      );
      const listed = yield* callPanel(PanelRpc, (client) =>
        client["database.list"]({ envId: found.envId }),
      );
      const tunnel = listed.find((item) => item.id === id)?.tunnel ?? false;
      return { id: found.id, name: found.id, status: found.status, tunnelEnabled: tunnel };
    }),
  deleteDatabase: ({ id }) =>
    callPanel(PanelRpc, (client) =>
      client["database.delete"]({ databaseId: id, idempotencyKey: crypto.randomUUID() }),
    ).pipe(Effect.asVoid),
  restoreDatabase: ({ db, at }) =>
    callPanel(PanelRpc, (client) =>
      client["database.restore"]({
        databaseId: db,
        pointInTime: at,
        idempotencyKey: crypto.randomUUID(),
      }),
    ).pipe(Effect.map(toRestore)),
  confirmRestore: ({ id }) =>
    callPanel(PanelRpc, (client) =>
      client["restore.confirm"]({ restoreId: id, idempotencyKey: crypto.randomUUID() }),
    ).pipe(Effect.map(toRestore)),
  discardRestore: ({ id }) =>
    callPanel(PanelRpc, (client) =>
      client["restore.discard"]({ restoreId: id, idempotencyKey: crypto.randomUUID() }),
    ).pipe(Effect.map(toRestore)),
  listVms: () => orgCall((orgId) => vmsIn(orgId).pipe(Effect.map((items) => items.map(toVm)))),
  getVm: ({ vm }) => withVm(vm, vmDetail),
  // A registration token lives 24 h, the window the agent's registration documents. With a VM name, the token enrolls that VM
  // again, with its own roles (spec vm-reenroll).
  issueVmToken: ({ roles, vm }) => {
    const issue = (orgId: string, wanted: ReadonlyArray<string>, vmId?: string) =>
      callPanel(PanelRpc, (client) =>
        client["vm.createRegistrationToken"]({
          orgId,
          roles: [...wanted],
          expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
          idempotencyKey: crypto.randomUUID(),
          ...(vmId === undefined ? {} : { vmId }),
        }),
      );
    return vm === undefined
      ? orgCall((orgId) => issue(orgId, roles))
      : orgCall((orgId) => withVm(vm, (vmId, found) => issue(orgId, found.roles, vmId)));
  },
  uncordonVm: ({ vm }) =>
    withVm(vm, (vmId) =>
      callPanel(PanelRpc, (client) =>
        client["vm.uncordon"]({ vmId, idempotencyKey: crypto.randomUUID() }),
      ).pipe(Effect.map(toVm)),
    ),
  cordonVm: ({ vm }) =>
    withVm(vm, (vmId) =>
      callPanel(PanelRpc, (client) => client["vm.cordon"]({ vmId })).pipe(Effect.map(toVm)),
    ),
  drainVm: ({ vm }) =>
    withVm(vm, (vmId) =>
      callPanel(PanelRpc, (client) => client["vm.drain"]({ vmId })).pipe(
        Effect.flatMap(() => vmDetail(vmId)),
      ),
    ),
  setVmMaintenance: ({ vm, enabled }) =>
    withVm(vm, (vmId) =>
      (enabled
        ? callPanel(PanelRpc, (client) => client["vm.maintenance"]({ vmId }))
        : callPanel(PanelRpc, (client) =>
            client["vm.maintenanceExit"]({ vmId, idempotencyKey: crypto.randomUUID() }),
          )
      ).pipe(Effect.flatMap(() => vmDetail(vmId))),
    ),
  decommissionVm: ({ vm }) =>
    withVm(vm, (vmId) =>
      callPanel(PanelRpc, (client) => client["vm.decommission"]({ vmId })).pipe(Effect.asVoid),
    ),
  addDomain: ({ domain, service: ref }) =>
    withService(ref, ({ service }) =>
      callPanel(PanelRpc, (client) =>
        client["domain.add"]({
          serviceId: service.id,
          host: domain,
          idempotencyKey: crypto.randomUUID(),
        }),
      ).pipe(
        Effect.map((added) => ({
          domain: added.host,
          // expectedTxt is the whole record line, "<name> TXT <value>"; the value is what follows TXT (bug domain-txt-value).
          txt: {
            name: domainTxtName(added.host),
            value: added.expectedTxt.split(" TXT ").at(-1) ?? added.expectedTxt,
          },
        })),
      ),
    ),
  domainStatus: ({ domain, service: ref }) =>
    withService(ref, ({ service }) =>
      domainOf(service.id, domain).pipe(Effect.map(domainStatusOf)),
    ),
  verifyDomain: ({ domain, service: ref }) =>
    withService(ref, ({ service }) =>
      callPanel(PanelRpc, (client) =>
        client["domain.verify"]({
          serviceId: service.id,
          host: domain,
          idempotencyKey: crypto.randomUUID(),
        }),
      ).pipe(Effect.map(domainStatusOf)),
    ),
  removeDomain: ({ domain, service: ref }) =>
    withService(ref, ({ service }) =>
      callPanel(PanelRpc, (client) =>
        client["domain.remove"]({
          serviceId: service.id,
          host: domain,
          idempotencyKey: crypto.randomUUID(),
        }),
      ).pipe(Effect.asVoid),
    ),
  // The panel filters by time only; the actor filter and the limit are applied here.
  queryAudit: ({ limit, since, actor }) =>
    orgCall((orgId) =>
      callPanel(PanelRpc, (client) =>
        client["audit.query"]({ orgId, ...(since === undefined ? {} : { from: since }) }),
      ).pipe(
        Effect.map((events) =>
          events
            .filter((event) => actor === undefined || event.actor === actor)
            .slice(0, limit)
            .map(toAudit),
        ),
      ),
    ),
  exportAudit: ({ format, since }) =>
    orgCall((orgId) => {
      if (format !== "json" && format !== "ndjson") {
        return Effect.fail(
          new PlatError({
            message: `audit format "${format}" is not supported`,
            cause: "The panel exports audit events as json or ndjson only.",
            fix: "Pass --format json or --format ndjson.",
          }),
        );
      }
      return callPanel(PanelRpc, (client) =>
        client["audit.export"]({ orgId, ...(since === undefined ? {} : { from: since }) }),
      ).pipe(
        Effect.map((events) => {
          const rows = events.map(toAudit);
          const content =
            format === "json"
              ? JSON.stringify(rows)
              : rows.map((row) => JSON.stringify(row)).join("\n");
          return { format, content };
        }),
      );
    }),
  setMember: ({ user, role }) => {
    const roles = MemberSetRequest.fields.role;
    if (!Schema.is(roles)(role)) {
      return Effect.fail(
        new PlatError({
          message: `"${role}" is not a panel role`,
          cause: `The panel roles are ${roles.literals.join(", ")}.`,
          fix: "Pass one of those roles, for example --role viewer.",
        }),
      );
    }
    return orgCall((orgId) =>
      callPanel(PanelRpc, (client) =>
        client["member.set"]({ scopeType: "org", scopeId: orgId, userId: user, role }),
      ).pipe(Effect.map((member) => ({ user: member.userId, role: member.role }))),
    );
  },
  removeMember: ({ user }) =>
    orgCall((orgId) =>
      callPanel(PanelRpc, (client) =>
        client["member.remove"]({ scopeType: "org", scopeId: orgId, userId: user }),
      ).pipe(Effect.asVoid),
    ),
  getOrg: () => orgCall((orgId) => callPanel(PanelRpc, (client) => client["org.get"]({ orgId }))),
  createToken: ({ name, role, days, project }) =>
    orgCall((orgId) =>
      Effect.gen(function* () {
        if (!isRole(role))
          return yield* Effect.fail(
            new PlatError({
              message: `"${role}" is not a role`,
              cause: `An API token carries one of these roles: ${ROLES.join(", ")}.`,
              fix: "Pass --role with one of them; the token can do what the role allows, and no more than your own role.",
            }),
          );
        if (!Number.isInteger(days) || days < 1 || days > 365)
          return yield* Effect.fail(
            new PlatError({
              message: `${days} days is not a token lifetime`,
              cause: "An API token expires after 1 to 365 days.",
              fix: "Pass --days between 1 and 365.",
            }),
          );
        const scope =
          project === undefined
            ? { scopeType: "org" as const, scopeId: orgId }
            : { scopeType: "project" as const, scopeId: (yield* projectNamed(orgId, project)).id };
        const created = yield* callPanel(PanelRpc, (client) =>
          client["apiToken.create"]({
            name,
            ...scope,
            role,
            expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
            idempotencyKey: crypto.randomUUID(),
          }),
        );
        return { id: created.id, name, token: created.token };
      }),
    ),
  revokeToken: ({ id }) =>
    callPanel(PanelRpc, (client) => client["apiToken.revoke"]({ tokenId: id })).pipe(Effect.asVoid),
};
