// caddy.reload is an operation like the others: the panel's config goes through applyCaddyConfig, and a write that fails
// is a refusal with a fix, with no caddy command run. The live write path is covered by vm-caddy.test.ts on a VM.
import { expect, test } from "bun:test";
import { Effect, FileSystem, Layer, Path, PlatformError } from "effect";
import { asResult, runOperation } from "@/exec/agent-exec";
import { CADDY_CONFIG_PATH } from "@/exec/caddy";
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
