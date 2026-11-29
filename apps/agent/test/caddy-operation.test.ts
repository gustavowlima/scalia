// caddy.reload is an operation like the others: the panel's config goes through applyCaddyConfig, and a write that fails
// is a refusal with a fix, with no caddy command run. The live write path is covered by vm-caddy.test.ts on a VM.
import { expect, test } from "bun:test";
import { Effect, FileSystem, Layer, Path, PlatformError } from "effect";
import { asResult, runOperation } from "@/exec/agent-exec";
import { applyCaddyConfig, CADDY_CONFIG_PATH } from "@/exec/caddy";
import { ExecLock } from "@/exec/exec-lock";
import { Redactor } from "@/exec/redact";
import { SecretsRestored } from "@/exec/secrets-restored";
import { fakeCommandRunner } from "./support/fake-host";
import { fakeVault } from "./support/fake-seal";

test("caddy.reload refuses with a fix when the config cannot be written, and runs no caddy command", async () => {
  const runner = fakeCommandRunner();
  const denied = (method: string) =>
    PlatformError.systemError({
      _tag: "PermissionDenied",
      module: "FileSystem",
      method,
      pathOrDescriptor: CADDY_CONFIG_PATH,
    });
  const layer = Layer.mergeAll(
    runner.layer,
    ExecLock.layer,
    SecretsRestored.layer,
    Path.layer,
    Redactor.layer,
    fakeVault().layer,
    FileSystem.layerNoop({
      readFileString: () => Effect.fail(denied("readFileString")),
      makeDirectory: () => Effect.fail(denied("makeDirectory")),
      remove: () => Effect.void,
    }),
  );
  const result = await Effect.runPromise(
    asResult(runOperation({ op: "caddy.reload", config: { admin: {} } })).pipe(
      Effect.provide(layer),
    ),
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.kind).toBe("executor");
    expect(result.error.cause).toContain(CADDY_CONFIG_PATH);
    expect(result.error.fix.length).toBeGreaterThan(0);
  }
  expect(runner.calls).toEqual([]);
});

// Bug edge-caddy-first-config: on a fresh edge Caddy is not running (its unit needs a config file that does not exist yet), so
// the first caddy.reload had no admin socket to reach, the file was put back, and Caddy never started: no domain could be served
// or certified. With no running Caddy, the unit is started from the config (spec os-agnostic-hosts: Caddy runs in its Podman
// service, so there is no caddy binary on the host to validate with; Caddy refuses a config it cannot load by not starting).
test("the first config of an edge, with no running Caddy, starts the Caddy unit", async () => {
  const { fakeCommandRunner: runnerOf } = await import("./support/fake-host");
  const { BunServices } = await import("@effect/platform-bun");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const configPath = `${mkdtempSync(`${tmpdir()}/caddy-`)}/config.json`;
  const runner = runnerOf((args) =>
    args.includes("caddy") && args.includes("reload")
      ? {
          exitCode: 1,
          output: "dial unix /run/caddy/admin.sock: connect: no such file or directory",
        }
      : { exitCode: 0, output: "" },
  );
  const result = await Effect.runPromise(
    applyCaddyConfig({ apps: {} }, configPath).pipe(
      Effect.provide(Layer.mergeAll(runner.layer, BunServices.layer)),
    ),
  );
  expect(result).toEqual({ ok: true, value: undefined });
  expect(runner.calls).toContainEqual(["systemctl", "start", "scalia-caddy.service"]);
});
