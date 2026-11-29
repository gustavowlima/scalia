import { describe, expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, Exit, Stdio, Stream } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";
import { NotConnectedClient, type PanelClient, PanelService } from "@/client";
import { platCommands } from "@/commands";
import { root } from "@/commands/root";

const app = root.pipe(Command.withSubcommands(platCommands));

const encoder = new TextEncoder();

// Overrides only the methods a test cares about; any other call still fails as not connected.
const fakeClient = (overrides: Partial<PanelClient>): PanelClient => ({
  ...NotConnectedClient,
  ...overrides,
});

interface RunOptions {
  readonly client?: PanelClient;
  readonly stdin?: string;
  readonly stdinIsTerminal?: boolean;
}

// Runs the real command tree in-process with captured console output and a fake panel.
const runPlat = (args: ReadonlyArray<string>, options: RunOptions = {}) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(Command.runWith(app, { version: "test" })(args));
    return {
      failed: Exit.isFailure(exit),
      logs: yield* TestConsole.logLines,
      errors: yield* TestConsole.errorLines,
    };
  }).pipe(
    Effect.provide(TestConsole.layer),
    Effect.provide(
      Stdio.layerTest({
        ...(options.stdin === undefined
          ? {}
          : { stdin: Stream.make(encoder.encode(options.stdin)) }),
        stdinIsTerminal: Effect.succeed(options.stdinIsTerminal ?? false),
        stdoutIsTerminal: Effect.succeed(false),
      }),
    ),
    Effect.provideService(PanelService, options.client ?? NotConnectedClient),
    Effect.provide(BunServices.layer),
    Effect.runPromise,
  );

describe("deploy", () => {
  test("refuses a :latest tag before calling the panel", async () => {
    const calls: Array<string> = [];
    const client = fakeClient({
      deploy: () => {
        calls.push("deploy");
        return Effect.die("deploy must not be reached");
      },
    });

    const result = await runPlat(
      ["deploy", "--service", "api", "--image", "registry.example/app:latest"],
      { client },
    );

    expect(result.failed).toBe(true);
    expect(calls).toEqual([]);
    expect(result.errors.join("\n")).toContain("not a sha256 digest reference");
  });

  test("sends a digest reference and shows the phases the panel returns", async () => {
    const calls: Array<string> = [];
    const digest = `registry.example/app@sha256:${"a".repeat(64)}`;
    const client = fakeClient({
      deploy: ({ service }) => {
        calls.push("deploy");
        return Effect.succeed({
          service,
          release: 7,
          phases: [
            { name: "pull", status: "done" },
            { name: "switch", status: "pending" },
          ],
        });
      },
    });

    const result = await runPlat(["deploy", "--service", "api", "--image", digest], { client });

    expect(result.failed).toBe(false);
    expect(calls).toEqual(["deploy"]);
    expect(result.logs.join("\n")).toContain("pull: done");
    expect(result.logs.join("\n")).toContain("switch: pending");
  });
});

// Bug deploy-failure-cause: a rolled-back rollout always printed "did not pass its health check", whatever stopped it (on
// OrbStack: an unsigned image at scaleNew). The cause and fix the panel recorded for the operation are printed.
test("a rolled-back deploy prints the cause and fix the panel recorded", async () => {
  const digest = `registry.example/app@sha256:${"a".repeat(64)}`;
  const client = fakeClient({
    deploy: ({ service }) =>
      Effect.succeed({ service, release: 3, phases: [], operationId: "op-9" }),
    followOperation: ({ onPhase }) =>
      onPhase("rolled_back", "pending", {
        cause: "Step scaleNew failed: no signature verifies against an organization key",
        fix: "Sign the image with an organization key, then deploy again",
      }).pipe(Effect.as("rolled_back")),
  });
  const result = await runPlat(["deploy", "--service", "api", "--image", digest], { client });
  expect(result.failed).toBe(true);
  const errors = result.errors.join("\n");
  expect(errors).toContain("no signature verifies against an organization key");
  expect(errors).toContain("Sign the image with an organization key");
  expect(errors).not.toContain("health check");
});

describe("secret", () => {
  test("set refuses a value passed as an argument and never echoes it", async () => {
    const calls: Array<string> = [];
    const client = fakeClient({
      setSecret: () => {
        calls.push("setSecret");
        return Effect.die("setSecret must not be reached");
      },
    });

    const result = await runPlat(["secret", "set", "API_KEY", "hunter2"], { client });

    expect(result.failed).toBe(true);
    expect(calls).toEqual([]);
    expect(result.errors.join("\n")).not.toContain("hunter2");
    expect(result.errors.join("\n")).toContain("--stdin");
  });

  test("set reads the value from stdin when --stdin is given", async () => {
    const stored: Array<string> = [];
    const client = fakeClient({
      setSecret: ({ name, value }) => {
        stored.push(`${name}=${value}`);
        return Effect.succeed({ name, version: 1 });
      },
    });

    const result = await runPlat(["secret", "set", "API_KEY", "--stdin"], {
      client,
      stdin: "s3cret\n",
    });

    expect(result.failed).toBe(false);
    expect(stored).toEqual(["API_KEY=s3cret"]);
    expect(result.logs.join("\n")).not.toContain("s3cret");
  });

  test("set refuses to read from a terminal without --stdin", async () => {
    const calls: Array<string> = [];
    const client = fakeClient({
      setSecret: () => {
        calls.push("setSecret");
        return Effect.die("setSecret must not be reached");
      },
    });

    const result = await runPlat(["secret", "set", "API_KEY"], {
      client,
      stdinIsTerminal: true,
    });

    expect(result.failed).toBe(true);
    expect(calls).toEqual([]);
    expect(result.errors.join("\n")).toContain("terminal");
  });

  test("reveal refuses without --yes when there is no terminal", async () => {
    const calls: Array<string> = [];
    const client = fakeClient({
      revealSecret: () => {
        calls.push("revealSecret");
        return Effect.die("revealSecret must not be reached");
      },
    });

    const result = await runPlat(["secret", "reveal", "API_KEY"], { client });

    expect(result.failed).toBe(true);
    expect(calls).toEqual([]);
    expect(result.errors.join("\n")).toContain("--yes");
  });

  test("reveal with --yes prints the value", async () => {
    const client = fakeClient({
      revealSecret: ({ name }) => Effect.succeed({ name, value: "visible" }),
    });

    const result = await runPlat(["secret", "reveal", "API_KEY", "--yes"], { client });

    expect(result.failed).toBe(false);
    expect(result.logs).toEqual(["visible"]);
  });
});

describe("--json output", () => {
  test("prints a single parseable JSON object", async () => {
    const client = fakeClient({
      listProjects: () => Effect.succeed([{ name: "demo" }]),
    });

    const result = await runPlat(["--json", "project", "list"], { client });

    expect(result.failed).toBe(false);
    expect(result.logs).toHaveLength(1);
    const parsed: unknown = JSON.parse(result.logs[0] as string);
    expect(parsed).toEqual({
      ok: true,
      command: "project list",
      projects: [{ name: "demo" }],
    });
  });

  test("prints parseable JSON errors on stdout", async () => {
    const result = await runPlat(["--json", "project", "list"]);

    expect(result.failed).toBe(true);
    const parsed: unknown = JSON.parse(result.logs[0] as string);
    expect(parsed).toMatchObject({ ok: false, command: "project list" });
  });
});

describe("NotConnectedClient", () => {
  test("failures print the message, the cause and the fix", async () => {
    const result = await runPlat(["project", "list"]);

    expect(result.failed).toBe(true);
    const output = result.errors.join("\n");
    expect(output).toContain("not connected to a panel yet");
    expect(output).toContain("cause:");
    expect(output).toContain("fix:");
  });
});

describe("destructive confirmations", () => {
  test("vm decommission refuses without --yes and without a terminal", async () => {
    const calls: Array<string> = [];
    const client = fakeClient({
      decommissionVm: () => {
        calls.push("decommissionVm");
        return Effect.die("decommissionVm must not be reached");
      },
    });

    const result = await runPlat(["vm", "decommission", "vm-1"], { client });

    expect(result.failed).toBe(true);
    expect(calls).toEqual([]);
    expect(result.errors.join("\n")).toContain("--yes");
  });
});
