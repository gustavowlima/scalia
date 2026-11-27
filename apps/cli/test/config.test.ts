import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, type FileSystem, type Path } from "effect";
import { readConfig, writeConfig } from "@/config";

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)));

const modeOf = (path: string) => statSync(path).mode & 0o777;

describe("config", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "scalia-config-"));
    process.env.SCALIA_CONFIG_DIR = dir;
  });

  afterEach(() => {
    Reflect.deleteProperty(process.env, "SCALIA_CONFIG_DIR");
    rmSync(dir, { recursive: true, force: true });
  });

  test("round-trips a written config", async () => {
    const config = { panelUrl: "https://panel.example.test" };

    await run(writeConfig(config));

    expect(await run(readConfig)).toEqual(config);
  });

  test("writes config.json with mode 0600 inside a 0700 directory", async () => {
    await run(writeConfig({ panelUrl: "https://panel.example.test" }));

    expect(modeOf(join(dir, "config.json"))).toBe(0o600);
    expect(modeOf(dir)).toBe(0o700);
  });
});
