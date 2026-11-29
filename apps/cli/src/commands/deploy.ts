import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { PanelService } from "@/client";
import { emit, runCommand } from "@/commands/output";
import { requireDigest } from "@/commands/validate";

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
  },
  ({ name, project, environment }) =>
    runCommand("service create", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const service = yield* client.createService({ project, environment, name });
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

const serviceFlag = Flag.String("service").pipe(Flag.withDescription("Service name"));

export const deploy = Command.make(
  "deploy",
  {
    image: Flag.String("image").pipe(
      Flag.withDescription("Image digest reference, name@sha256:<digest>"),
    ),
    service: serviceFlag,
  },
  ({ image, service }) =>
    runCommand("deploy", (json) =>
      Effect.gen(function* () {
        // Refused before the panel is called: a tag is never a valid deploy target.
        yield* requireDigest(image);
        const client = yield* PanelService;
        const deployment = yield* client.deploy({ service, image });
        yield* emit(json, "deploy", { deployment }, [
          `Release ${deployment.release} of ${service} is rolling out.`,
          ...phaseLines(deployment.phases),
        ]);
      }),
    ),
).pipe(Command.withDescription("Deploy an image digest to a service."));

export const rollback = Command.make(
  "rollback",
  {
    service: serviceFlag,
    release: Flag.Int("release").pipe(Flag.withDescription("Release number")),
  },
  ({ service, release }) =>
    runCommand("rollback", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const deployment = yield* client.rollback({ service, release });
        yield* emit(json, "rollback", { deployment }, [
          `Rolling ${service} back to release ${release} (now release ${deployment.release}).`,
          ...phaseLines(deployment.phases),
        ]);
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

export const status = Command.make("status", {}, () =>
  runCommand("status", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const services = yield* client.status();
      yield* emit(
        json,
        "status",
        { services },
        services.length === 0
          ? ["No services."]
          : services.map(
              (s) => `${s.name}: ${s.status}${s.release === null ? "" : ` (release ${s.release})`}`,
            ),
      );
    }),
  ),
).pipe(Command.withDescription("Show the status of this VM's services."));
