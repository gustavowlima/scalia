import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpServer, BunServices } from "@effect/platform-bun";
import { Environment, EnvListRequest, Project, ProjectListRequest } from "@scalia/contracts";
import { Effect, type FileSystem, Layer, ManagedRuntime, type Path, Schema } from "effect";
import { Command } from "effect/cli";
import { HttpRouter, HttpServer } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import { TestConsole } from "effect/testing";
import { PanelService, type PlatError } from "@/client";
import { platCommands } from "@/commands";
import { root } from "@/commands/root";
import { writeConfig } from "@/config";
import { panelClient } from "@/rpc-client";

const TOKEN = "panel-token-123";
const ORG_ID = "org-1";

// The fake panel serves two procedures from the real contract schemas; its answers are set per test.
const FakeGroup = RpcGroup.make(
  Rpc.make("project.list", { payload: ProjectListRequest, success: Schema.Array(Project) }),
  Rpc.make("env.list", { payload: EnvListRequest, success: Schema.Array(Environment) }),
);

let projects: ReadonlyArray<typeof Project.Type> = [];
let answerNotImplemented = false;

const fakeHandlers = FakeGroup.toLayer({
  "project.list": () =>
    answerNotImplemented
      ? Effect.die(
          Object.assign(new Error("project.list is not built into this panel"), {
            name: "NotImplemented",
          }),
        )
      : Effect.succeed(projects),
  "env.list": () =>
    Effect.succeed([{ id: "env-1", projectId: "proj-1", name: "production", kind: "standard" }]),
});

const fakePanel = HttpRouter.serve(
  RpcServer.layerHttp({ group: FakeGroup, path: "/rpc", protocol: "http" }).pipe(
    Layer.provide(fakeHandlers),
    Layer.provide(RpcSerialization.layerJson),
  ),
  { disableLogger: true },
).pipe(Layer.provideMerge(BunHttpServer.layer({ port: 0 })));

const runtime = ManagedRuntime.make(fakePanel);
let panelUrl = "";

type FilesEffect<A, E> = Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>;

const runWithFiles = <A, E>(effect: FilesEffect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)));

const failureOf = <A>(effect: FilesEffect<A, PlatError>) => runWithFiles(Effect.flip(effect));

const app = root.pipe(Command.withSubcommands(platCommands));

// Runs the real command tree against the live client and captures what it prints.
const runCli = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* Effect.exit(Command.runWith(app, { version: "test" })(args));
    return { logs: yield* TestConsole.logLines };
  }).pipe(
    Effect.provide(TestConsole.layer),
    Effect.provideService(PanelService, panelClient),
    Effect.provide(BunServices.layer),
    Effect.runPromise,
  );

const project = (id: string, name: string): typeof Project.Type => ({
  id,
  orgId: ORG_ID,
  name,
  slug: name,
});

describe("panel client", () => {
  let dir: string;

  beforeAll(async () => {
    const server = await runtime.runPromise(HttpServer.HttpServer);
    if (server.address._tag === "UnixPathAddress") {
      throw new Error("The fake panel must listen on TCP.");
    }
    panelUrl = `http://127.0.0.1:${server.address.port}`;
  });

  afterAll(async () => {
    await runtime.dispose();
    Reflect.deleteProperty(process.env, "SCALIA_CONFIG_DIR");
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "scalia-panel-"));
    process.env.SCALIA_CONFIG_DIR = dir;
    answerNotImplemented = false;
    projects = [project("proj-1", "api"), project("proj-2", "web")];
    await runWithFiles(writeConfig({ panelUrl, panelToken: TOKEN, orgId: ORG_ID }));
  });

  test("resolves a project name to its ID and lists that project's environments", async () => {
    const environments = await runWithFiles(panelClient.listEnvironments({ project: "api" }));

    expect(environments).toEqual([{ project: "api", name: "production" }]);
  });

  test("refuses a project name that matches no project", async () => {
    const error = await failureOf(panelClient.listEnvironments({ project: "billing" }));

    expect(error.message).toBe('no project named "billing"');
    expect(error.fix).toContain("scalia project list");
  });

  test("refuses a project name that matches more than one project", async () => {
    projects = [project("proj-1", "api"), project("proj-2", "api")];

    const error = await failureOf(panelClient.listEnvironments({ project: "api" }));

    expect(error.message).toBe('project name "api" is ambiguous');
    expect(error.cause).toContain("2 projects");
    expect(error.fix).toContain("Rename");
  });

  test("a method without a panel procedure fails with a not-offered error and sends nothing", async () => {
    // No config is needed: the refusal happens before any call leaves the VM.
    Reflect.deleteProperty(process.env, "SCALIA_CONFIG_DIR");
    process.env.SCALIA_CONFIG_DIR = join(dir, "empty");

    const error = await failureOf(panelClient.status());

    expect(error.message).toBe("status is not offered by the panel yet");
    expect(String(error.cause)).toContain("status");
    expect(error.fix).toContain("upgrade the panel");
  });

  test("a missing organization in the config fails with an explanation", async () => {
    await runWithFiles(writeConfig({ panelUrl, panelToken: TOKEN }));

    const error = await failureOf(panelClient.listProjects());

    expect(error.message).toBe("no organization is set for this VM");
    expect(String(error.cause)).toContain("orgId");
    expect(error.fix).toContain("scalia login");
  });

  test("--json output of a successful call parses and keeps the documented shape", async () => {
    const { logs } = await runCli(["project", "list", "--json"]);

    const output = JSON.parse(logs.join("\n")) as {
      ok: boolean;
      command: string;
      projects: ReadonlyArray<{ name: string }>;
    };
    expect(output.ok).toBe(true);
    expect(output.command).toBe("project list");
    expect(output.projects).toEqual([{ name: "api" }, { name: "web" }]);
  });

  test("--json output of a refused call parses and carries cause and fix", async () => {
    await runWithFiles(writeConfig({ panelUrl, panelToken: TOKEN }));

    const { logs } = await runCli(["project", "list", "--json"]);

    const output = JSON.parse(logs.join("\n")) as {
      ok: boolean;
      error: { message: string; cause: string; fix: string };
    };
    expect(output.ok).toBe(false);
    expect(output.error.message).toBe("no organization is set for this VM");
    expect(output.error.fix).toContain("scalia login");
  });

  test("a NotImplemented defect from the panel reads as a version gap, not a crash", async () => {
    answerNotImplemented = true;

    const error = await failureOf(panelClient.listProjects());

    expect(error.message).toBe("this operation is not available in this panel version yet");
  });
});
