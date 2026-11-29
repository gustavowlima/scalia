import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { PanelService, PlatError } from "@/client";
import { emit, runCommand } from "@/commands/output";
import { commandWords, requireDigest } from "@/commands/validate";

const phaseLines = (phases: ReadonlyArray<{ readonly name: string; readonly status: string }>) =>
  phases.map((phase) => `  - ${phase.name}: ${phase.status}`);

const projectCreate = Command.make("create", { name: Argument.String("name") }, ({ name }) =>
  runCommand("project create", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const project = yield* client.createProject({ name });
      yield* emit(json, "project create", { project }, [`Created project ${project.name}.`]);
    }),
  ),
).pipe(Command.withDescription("Create a project."));

const projectList = Command.make("list", {}, () =>
  runCommand("project list", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const projects = yield* client.listProjects();
      yield* emit(
        json,
        "project list",
        { projects },
        projects.length === 0 ? ["No projects yet."] : projects.map((p) => p.name),
      );
    }),
  ),
).pipe(Command.withDescription("List projects."));

export const project = Command.make("project").pipe(
  Command.withDescription("Manage projects."),
  Command.withSubcommands([projectCreate, projectList]),
);

const projectFlag = Flag.String("project").pipe(Flag.withDescription("Project name"));

const envCreate = Command.make(
  "create",
  { name: Argument.String("name"), project: projectFlag },
  ({ name, project }) =>
    runCommand("env create", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const environment = yield* client.createEnvironment({ project, name });
        yield* emit(json, "env create", { environment }, [
          `Created environment ${environment.name} in ${environment.project}.`,
        ]);
      }),
    ),
).pipe(Command.withDescription("Create an environment inside a project."));

const envList = Command.make("list", { project: projectFlag }, ({ project }) =>
  runCommand("env list", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const environments = yield* client.listEnvironments({ project });
      yield* emit(
        json,
        "env list",
        { environments },
        environments.length === 0
          ? [`No environments in ${project}.`]
          : environments.map((e) => e.name),
      );
    }),
  ),
).pipe(Command.withDescription("List the environments of a project."));

export const env = Command.make("env").pipe(
  Command.withDescription("Manage environments."),
  Command.withSubcommands([envCreate, envList]),
);

const serviceCreate = Command.make(
  "create",
  {
    name: Argument.String("name"),
    project: projectFlag,
    environment: Flag.String("env").pipe(Flag.withDescription("Environment name")),
    port: Flag.Int("port").pipe(
      Flag.withDescription("Port the service listens on in its container"),
    ),
    replicas: Flag.Int("replicas").pipe(
      Flag.withDefault(1),
      Flag.withDescription("Number of replicas"),
    ),
    exposed: Flag.Boolean("exposed").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Serve the service on the internet through the edges"),
    ),
    healthPath: Flag.String("health-path").pipe(
      Flag.withDescription("HTTP path the health check probes, for example /healthz"),
    ),
    healthInterval: Flag.Int("health-interval").pipe(
      Flag.withDefault(10),
      Flag.withDescription("Seconds between health probes"),
    ),
    healthTimeout: Flag.Int("health-timeout").pipe(
      Flag.withDefault(2),
      Flag.withDescription("Seconds a health probe may take"),
    ),
    healthThreshold: Flag.Int("health-threshold").pipe(
      Flag.withDefault(3),
      Flag.withDescription("Failed probes in a row before a replica is unhealthy"),
    ),
    command: Flag.optional(
      Flag.String("command").pipe(
        Flag.withDescription(
          "Command the replica runs, split as a shell splits it (quotes group words), e.g. 'sh -c \"echo ok\"'",
        ),
      ),
    ),
    runUser: Flag.optional(
      Flag.Int("run-user").pipe(Flag.withDescription("Non-root UID the replica runs as")),
    ),
    pidsLimit: Flag.optional(
      Flag.Int("pids-limit").pipe(Flag.withDescription("Task limit of each replica (256 or more)")),
    ),
    size: Flag.Literals("size", ["nano", "micro", "small", "medium", "large"]).pipe(
      Flag.withDefault("small"),
      Flag.withDescription("Resource class of each replica"),
    ),
  },
  ({
    name,
    project,
    environment,
    port,
    replicas,
    exposed,
    healthPath,
    healthInterval,
    healthTimeout,
    healthThreshold,
    command,
    runUser,
    pidsLimit,
    size,
  }) =>
    runCommand("service create", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const words = Option.isSome(command) ? yield* commandWords(command.value) : undefined;
        const service = yield* client.createService({
          project,
          environment,
          name,
          port,
          replicas,
          exposed,
          healthCheck: {
            path: healthPath,
            intervalSeconds: healthInterval,
            timeoutSeconds: healthTimeout,
            threshold: healthThreshold,
          },
          resourceClass: size,
          ...(words === undefined ? {} : { command: words }),
          ...(Option.isSome(runUser) ? { runUser: runUser.value } : {}),
          ...(Option.isSome(pidsLimit) ? { pidsLimit: pidsLimit.value } : {}),
        });
        yield* emit(json, "service create", { service }, [
          `Created service ${service.name} in ${environment}.`,
        ]);
      }),
    ),
).pipe(Command.withDescription("Create a service in an environment."));

const serviceGet = Command.make("get", { name: Argument.String("name") }, ({ name }) =>
  runCommand("service get", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const service = yield* client.getService({ name });
      yield* emit(json, "service get", { service }, [
        `${service.name} (${service.project}/${service.environment})`,
        `  image: ${service.image ?? "none deployed"}`,
        `  replicas: ${service.replicas}`,
        `  port: ${service.port ?? "none"}`,
      ]);
    }),
  ),
).pipe(Command.withDescription("Show a service."));

const serviceUpdate = Command.make(
  "update",
  {
    name: Argument.String("name"),
    replicas: Flag.optional(Flag.Int("replicas")),
    port: Flag.optional(Flag.Int("port")),
  },
  ({ name, replicas, port }) =>
    runCommand("service update", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const changes: { replicas?: number; port?: number } = {};
        if (Option.isSome(replicas)) changes.replicas = replicas.value;
        if (Option.isSome(port)) changes.port = port.value;
        const service = yield* client.updateService({ name, ...changes });
        yield* emit(json, "service update", { service }, [`Updated service ${service.name}.`]);
      }),
    ),
).pipe(Command.withDescription("Change a service's replicas or port."));

export const service = Command.make("service").pipe(
  Command.withDescription("Manage services."),
  Command.withSubcommands([serviceCreate, serviceGet, serviceUpdate]),
);

const serviceFlag = Flag.String("service").pipe(
  Flag.withDescription("Service, as <project>/<environment>/<service>"),
);

const noWaitFlag = Flag.Boolean("no-wait").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Return once the rollout starts, without following its phases"),
);

type OperationError = { readonly cause: string; readonly fix: string };

// Follows the rollout's phases until it ends, printing each change; answers with the last phase and the error the panel
// recorded, if any.
const follow = (json: boolean, operationId: string | undefined) =>
  Effect.gen(function* () {
    if (operationId === undefined) return undefined;
    const client = yield* PanelService;
    let error: OperationError | undefined;
    const phase = yield* client.followOperation({
      operationId,
      onPhase: (phase, step, recorded) => {
        if (recorded !== undefined) error = recorded;
        return json ? Effect.void : Console.log(`  - ${phase} (${step})`);
      },
    });
    return { phase, error };
  });

const outcomeLines = (phase: string | undefined): ReadonlyArray<string> =>
  phase === undefined
    ? []
    : phase === "done"
      ? ["Done: the new release serves all traffic."]
      : [`Ended in ${phase}.`];

// A rollout the panel rolled back is a failed command: the previous release keeps serving. The cause and fix are the ones
// the panel recorded (bug deploy-failure-cause); a panel that recorded none gets the general advice.
const rolledBack = (service: string, error: OperationError | undefined) =>
  Effect.fail(
    new PlatError({
      message: `the rollout of ${service} was rolled back`,
      cause:
        error === undefined
          ? "The new release did not complete, so the previous release keeps serving."
          : `${error.cause}. The previous release keeps serving.`,
      fix:
        error?.fix ??
        `Read the replica logs with scalia logs --service ${service}, fix the release, then deploy again.`,
    }),
  );

export const deploy = Command.make(
  "deploy",
  {
    image: Flag.String("image").pipe(
      Flag.withDescription("Image digest reference, name@sha256:<digest>"),
    ),
    service: serviceFlag,
    noWait: noWaitFlag,
  },
  ({ image, service, noWait }) =>
    runCommand("deploy", (json) =>
      Effect.gen(function* () {
        // Refused before the panel is called: a tag is never a valid deploy target.
        yield* requireDigest(image);
        const client = yield* PanelService;
        const deployment = yield* client.deploy({ service, image });
        if (!json)
          yield* Console.log(`Release ${deployment.release} of ${service} is rolling out.`);
        const followed = noWait ? undefined : yield* follow(json, deployment.operationId);
        const phase = followed?.phase;
        yield* emit(json, "deploy", { deployment, ...(phase === undefined ? {} : { phase }) }, [
          ...(phase === undefined ? phaseLines(deployment.phases) : []),
          ...outcomeLines(phase),
        ]);
        if (phase === "rolled_back") return yield* rolledBack(service, followed?.error);
      }),
    ),
).pipe(Command.withDescription("Deploy an image digest to a service."));

export const rollback = Command.make(
  "rollback",
  {
    service: serviceFlag,
    release: Flag.Int("release").pipe(Flag.withDescription("Release number")),
    noWait: noWaitFlag,
  },
  ({ service, release, noWait }) =>
    runCommand("rollback", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const deployment = yield* client.rollback({ service, release });
        if (!json)
          yield* Console.log(
            `Rolling ${service} back to release ${release} (now release ${deployment.release}).`,
          );
        const followed = noWait ? undefined : yield* follow(json, deployment.operationId);
        const phase = followed?.phase;
        yield* emit(json, "rollback", { deployment, ...(phase === undefined ? {} : { phase }) }, [
          ...(phase === undefined ? phaseLines(deployment.phases) : []),
          ...outcomeLines(phase),
        ]);
        if (phase === "rolled_back") return yield* rolledBack(service, followed?.error);
      }),
    ),
).pipe(Command.withDescription("Roll a service back to an earlier release."));

export const releases = Command.make("releases", { service: serviceFlag }, ({ service }) =>
  runCommand("releases", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const list = yield* client.listReleases({ service });
      yield* emit(
        json,
        "releases",
        { releases: list },
        list.length === 0
          ? [`No releases for ${service}.`]
          : list.map(
              (r) =>
                `#${r.release}  ${r.status}  ${r.image}${r.createdAt === null ? "" : `  ${r.createdAt}`}`,
            ),
      );
    }),
  ),
).pipe(Command.withDescription("List the releases of a service."));

export const status = Command.make(
  "status",
  { env: Flag.String("env").pipe(Flag.withDescription("Environment, as <project>/<environment>")) },
  ({ env }) =>
    runCommand("status", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const services = yield* client.status({ env });
        yield* emit(
          json,
          "status",
          { services },
          services.length === 0
            ? ["No services."]
            : services.map(
                (s) =>
                  `${s.name}: ${s.status}${s.release === null ? "" : ` (release ${s.release})`}`,
              ),
        );
      }),
    ),
).pipe(Command.withDescription("Show the services of an environment and their live release."));
