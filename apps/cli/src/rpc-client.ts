import { domainTxtName, MemberSetRequest, PanelRpc } from "@scalia/contracts";
import {
  Duration,
  Effect,
  type FileSystem,
  Layer,
  type Path,
  Predicate,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { type Rpc, RpcClient, RpcClientError, type RpcGroup, RpcSerialization } from "effect/rpc";
import { type PanelClient, type PanelRequirements, PlatError } from "@/client";
import { readConfig } from "@/config";

// The panel serves its RPC procedures under this path (apps/api/src/server.ts).
const RPC_PATH = "/rpc";
// A silent panel must not hang a command forever.
const DEFAULT_TIMEOUT = Duration.seconds(30);

export interface PanelConnection {
  readonly url: string;
  readonly token: string;
}

const notLoggedIn = new PlatError({
  message: "not logged in to the panel",
  cause: "The panel rejected the request or no API token is stored for this VM.",
  fix: "Run `scalia login` to store a valid API token for this VM.",
});

const isHttpUrl = (value: string): boolean => {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

const loadConfig = readConfig.pipe(
  Effect.mapError(
    (error) => new PlatError({ message: error.message, cause: error.cause, fix: error.fix }),
  ),
);

// The URL comes from the config file, then SCALIA_PANEL_URL. The token comes only from the config file.
export const resolvePanelConnection: Effect.Effect<
  PanelConnection,
  PlatError,
  FileSystem.FileSystem | Path.Path
> = Effect.gen(function* () {
  const config = yield* loadConfig;
  const url = config.panelUrl ?? Bun.env.SCALIA_PANEL_URL;
  if (url === undefined || url.trim() === "") {
    return yield* Effect.fail(
      new PlatError({
        message: "no panel URL is configured",
        cause: "This VM does not know which panel to talk to yet.",
        fix: "Run `scalia login` to connect this VM to a panel, or set SCALIA_PANEL_URL to the panel's http or https address.",
      }),
    );
  }
  if (!isHttpUrl(url)) {
    return yield* Effect.fail(
      new PlatError({
        message: "the panel URL is not an http or https address",
        cause: `"${url}" is not an http or https URL.`,
        fix: "Run `scalia login` with the panel's address, or correct SCALIA_PANEL_URL.",
      }),
    );
  }
  if (config.panelToken === undefined) {
    return yield* Effect.fail(notLoggedIn);
  }
  return { url: url.trim().replace(/\/+$/, ""), token: config.panelToken };
});

// The HTTP client adds the bearer token and fails non-2xx answers before the RPC protocol reads the body.
const panelHttpClient = (connection: PanelConnection) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      return HttpClient.filterStatusOk(
        HttpClient.mapRequest(client, HttpClientRequest.bearerToken(connection.token)),
      );
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));

const protocolFor = (connection: PanelConnection) =>
  RpcClient.layerProtocolHttp({ url: `${connection.url}${RPC_PATH}` }).pipe(
    Layer.provide(panelHttpClient(connection)),
    Layer.provide(RpcSerialization.layerJson),
  );

const tagOf = (error: unknown): string | undefined =>
  Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag) ? error._tag : undefined;

const describeCause = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return JSON.stringify(error) ?? String(error);
};

// The panel answers NotImplemented when a procedure exists in the contract but not in this panel build.
// Defects cross the wire as Errors that keep the name and message but not a custom _tag, so all three are checked.
const isNotImplemented = (error: unknown): boolean =>
  tagOf(error) === "NotImplemented" ||
  (error instanceof Error &&
    (error.name === "NotImplemented" || error.message.includes("NotImplemented")));

// Every failure a unary panel call can produce becomes a PlatError with cause and fix, never a defect.
const toPlatError = (url: string, error: unknown): PlatError => {
  if (error instanceof PlatError) return error;
  if (isNotImplemented(error)) {
    return new PlatError({
      message: "this operation is not available in this panel version yet",
      cause: "The panel answered NotImplemented for this request.",
      fix: "Upgrade the panel to a version that offers this operation, then run the command again.",
    });
  }
  if (error instanceof RpcClientError.RpcClientError) {
    // The serialized reason keeps the original StatusCodeError, which carries the HTTP response.
    const { reason } = error;
    if (reason._tag === "HttpError" && reason.cause instanceof HttpClientError.StatusCodeError) {
      const { status } = reason.cause.response;
      if (status === 401) return notLoggedIn;
      return new PlatError({
        message: "the panel rejected the request",
        cause: `${url} answered HTTP ${status}.`,
        fix: "Check that the panel is healthy and the panel URL is right, then run the command again.",
      });
    }
    return new PlatError({
      message: "could not reach the panel",
      cause: `${url} did not accept the connection: ${error.message}`,
      fix: "Check that the panel is running at this address and that this VM can reach it, then run the command again.",
    });
  }
  const tag = tagOf(error);
  if (tag === "TimeoutError") {
    return new PlatError({
      message: "the panel did not answer in time",
      cause: `No response from ${url} before the timeout.`,
      fix: "Check that the panel is running and reachable, then run the command again.",
    });
  }
  // Contract errors (NotFound, Forbidden, ...) already carry cause and fix.
  if (tag !== undefined && typeof error === "object" && error !== null) {
    const { cause, fix } = error as { readonly cause?: unknown; readonly fix?: unknown };
    if (typeof cause === "string" && typeof fix === "string") {
      return new PlatError({ message: `the panel refused the request (${tag})`, cause, fix });
    }
  }
  return new PlatError({
    message: "the panel call failed",
    cause: describeCause(error),
    fix: "Run the command again; if it keeps failing, check the panel URL with `scalia login`.",
  });
};

// Runs one unary call against the panel. Streams need a scope that outlives the consumer, so they get their own helper.
export const callPanel = <Rpcs extends Rpc.Any, A, E>(
  group: RpcGroup.RpcGroup<Rpcs>,
  use: (client: RpcClient.RpcClient<Rpcs, RpcClientError.RpcClientError>) => Effect.Effect<A, E>,
  options: { readonly timeout?: Duration.Input } = {},
): Effect.Effect<A, PlatError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const connection = yield* resolvePanelConnection;
    const timeout = options.timeout ?? DEFAULT_TIMEOUT;
    return yield* Effect.scoped(
      RpcClient.make(group).pipe(
        Effect.flatMap((client) =>
          use(client).pipe(
            Effect.timeout(timeout),
            // A handler defect on the panel must reach the user as a PlatError, not as a crash.
            Effect.catchDefect((defect) => Effect.fail(toPlatError(connection.url, defect))),
          ),
        ),
        Effect.provide(protocolFor(connection)),
        Effect.mapError((error) => toPlatError(connection.url, error)),
      ),
    );
  });

// The organization comes from the config file; `scalia login` stores it next to the token.
export const resolveOrgId: Effect.Effect<string, PlatError, FileSystem.FileSystem | Path.Path> =
  Effect.gen(function* () {
    const config = yield* loadConfig;
    const orgId = config.orgId?.trim();
    if (orgId === undefined || orgId === "") {
      return yield* Effect.fail(
        new PlatError({
          message: "no organization is set for this VM",
          cause:
            "The config file has no orgId, so the panel cannot tell which organization this command works in.",
          fix: 'Run `scalia login` to store the organization for this VM, or add an "orgId" field to the config file.',
        }),
      );
    }
    return orgId;
  });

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

const notOffered = (operation: string, cause: string) =>
  new PlatError({
    message: `${operation} is not offered by the panel yet`,
    cause,
    fix: "Use the panel's web console for this action, or upgrade the panel to a version that offers it.",
  });

const needsInput = (operation: string, cause: string) =>
  new PlatError({
    message: `${operation} needs input this CLI does not take yet`,
    cause,
    fix: "Ask for the missing settings to be added to this command, or set them in the panel console.",
  });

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
const toVm = (vm: { readonly id: string; readonly state: string }) => ({
  id: vm.id,
  status: vm.state,
  cordoned: vm.state === "cordoned",
  maintenance: vm.state === "maintenance",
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
const withVm = <A>(name: string, use: (vmId: string) => Panel<A>): Panel<A> =>
  orgCall((orgId) =>
    vmsIn(orgId).pipe(
      Effect.flatMap((items) => pickOne("vm", name, items, "scalia vm list")),
      Effect.flatMap((found) => use(found.id)),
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
  operation: { readonly kind: string; readonly phase: string },
) =>
  releasesOf(serviceId).pipe(
    Effect.map((releases) => ({
      service: ref,
      release: releases.reduce((newest, release) => Math.max(newest, release.number), 0),
      phases: [{ name: operation.kind, status: operation.phase }],
    })),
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
  // Creating a service needs a port, replicas, exposure and a health check; the command takes none of them yet.
  createService: () =>
    Effect.fail(
      needsInput(
        "service create",
        "The panel needs a port, a replica count, an exposure setting and a health check for a service; scalia service create takes none of them yet.",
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
        const operation = yield* callPanel(PanelRpc, (client) =>
          client["deploy.start"]({
            serviceId: service.id,
            imageDigest: digest,
            repository,
            idempotencyKey: crypto.randomUUID(),
          }),
        );
        return yield* deploymentOf(ref, service.id, operation);
      }),
    ),
  rollback: ({ service: ref, release }) =>
    withService(ref, ({ service }) =>
      callPanel(PanelRpc, (client) =>
        client["deploy.rollback"]({
          serviceId: service.id,
          releaseNumber: release,
          idempotencyKey: crypto.randomUUID(),
        }),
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
  status: () =>
    Effect.fail(
      notOffered(
        "status",
        "The panel has no procedure that summarizes the status of every service.",
      ),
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
  // A registration token lives 24 h, the window the agent's registration documents.
  issueVmToken: ({ roles }) =>
    orgCall((orgId) =>
      callPanel(PanelRpc, (client) =>
        client["vm.createRegistrationToken"]({
          orgId,
          roles: [...roles],
          expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
          idempotencyKey: crypto.randomUUID(),
        }),
      ),
    ),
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
          txt: { name: domainTxtName(added.host), value: added.expectedTxt },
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
