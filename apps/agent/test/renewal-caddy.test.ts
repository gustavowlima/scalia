import { afterEach, beforeEach, expect, test } from "bun:test";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import type { CommandResult } from "@/exec/agent-exec";
import { CommandRunner } from "@/exec/agent-exec";
import { applyCaddyConfig, CADDY_ADMIN_ADDRESS } from "@/exec/caddy";
import { renewWhenDue } from "@/net/renewal";

const HOUR = 3_600_000;
const window = { notBefore: new Date(0), notAfter: new Date(24 * HOUR) };
const at = (hours: number) => new Date(hours * HOUR);
const reply = (lifetimeHours: number) => ({
  certificatePem: "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
  notBefore: new Date(0).toISOString(),
  notAfter: new Date(lifetimeHours * HOUR).toISOString(),
});

test("a certificate in its first half is kept and the panel is not asked", async () => {
  let asked = 0;
  const result = await Effect.runPromise(
    renewWhenDue(
      window,
      at(5),
      Effect.sync(() => {
        asked++;
        return reply(24);
      }),
    ),
  );
  expect(result).toEqual({ ok: true, value: { kind: "kept", window } });
  expect(asked).toBe(0);
});

test("past half of its lifetime the certificate is renewed with the panel's window", async () => {
  const result = await Effect.runPromise(renewWhenDue(window, at(13), Effect.succeed(reply(24))));
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.value.kind).toBe("renewed");
});

test("a reply that breaks the lifetime limit or has an empty window is refused, not stored", async () => {
  const long = await Effect.runPromise(renewWhenDue(window, at(13), Effect.succeed(reply(48))));
  expect(long).toMatchObject({ ok: false, error: { kind: "lifetime-too-long" } });
  const empty = await Effect.runPromise(
    renewWhenDue(
      window,
      at(13),
      Effect.succeed({ ...reply(24), notAfter: new Date(0).toISOString() }),
    ),
  );
  expect(empty).toMatchObject({ ok: false, error: { kind: "invalid-window" } });
});

// Caddy: the config file is written, then reloaded through the admin socket; a refused reload restores the old file.
let dir = "";
let configPath = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scalia-caddy-"));
  configPath = join(dir, "config.json");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const runnerReturning = (result: CommandResult, calls: string[][]) =>
  Layer.succeed(CommandRunner, {
    run: (args) =>
      Effect.sync(() => {
        calls.push([...args]);
        return result;
      }),
    runStreams: (args) =>
      Effect.sync(() => {
        calls.push([...args]);
        return { exitCode: result.exitCode, stdout: result.output, stderr: "" };
      }),
  });

const apply = (config: Record<string, unknown>, layer: Layer.Layer<CommandRunner>) =>
  Effect.runPromise(
    applyCaddyConfig(config, configPath).pipe(
      Effect.provide(Layer.mergeAll(layer, BunServices.layer)),
    ),
  );

test("the config is written to the state file and reloaded through the admin socket", async () => {
  const calls: string[][] = [];
  const config = { admin: { listen: CADDY_ADMIN_ADDRESS }, apps: {} };
  const result = await apply(config, runnerReturning({ exitCode: 0, output: "" }, calls));
  expect(result).toEqual({ ok: true, value: undefined });
  expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual(config);
  expect(calls).toEqual([
    [
      "podman",
      "exec",
      "scalia-caddy",
      "caddy",
      "reload",
      "--config",
      configPath,
      "--address",
      CADDY_ADMIN_ADDRESS,
      "--force",
    ],
  ]);
});

test("a refused reload puts the previous file back, so the next boot starts from the running config", async () => {
  await writeFile(configPath, JSON.stringify({ previous: true }));
  const result = await apply(
    { next: true },
    runnerReturning({ exitCode: 1, output: "bad route" }, []),
  );
  expect(result).toMatchObject({ ok: false, error: { kind: "caddy-reload" } });
  expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ previous: true });
});

test("a refused first config leaves no file behind", async () => {
  const result = await apply({ next: true }, runnerReturning({ exitCode: 1, output: "bad" }, []));
  expect(result).toMatchObject({ ok: false, error: { kind: "caddy-reload" } });
  await expect(access(configPath)).rejects.toThrow();
});
