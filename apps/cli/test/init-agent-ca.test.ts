import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, Exit } from "effect";
import { createAgentCaFiles, writeAgentCaFiles } from "@/init/agent-ca";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "scalia-ca-"));
  dirs.push(dir);
  return dir;
};
// The test runs as an ordinary user, so the "panel user" is this user: chown to oneself is allowed.
const self = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const PEMS = {
  rootCertificatePem: "root cert",
  rootKeyPem: "root key",
  intermediateCertificatePem: "intermediate cert",
  intermediateKeyPem: "intermediate key",
};
const run = <A, E>(effect: Effect.Effect<A, E, BunServices.BunServices>) =>
  Effect.runPromiseExit(effect.pipe(Effect.provide(BunServices.layer)));

test("writes the root to the offline directory and the intermediate where the panel reads it, keys at 0400", async () => {
  const dir = scratch();
  const files = {
    rootDir: dir,
    certPath: join(dir, "agent-ca.pem"),
    keyPath: join(dir, "agent-ca.key"),
  };
  const exit = await run(writeAgentCaFiles(PEMS, files, self));
  expect(Exit.isSuccess(exit)).toBe(true);
  expect(readFileSync(join(dir, "root-ca.key"), "utf8")).toBe("root key");
  expect(readFileSync(files.keyPath, "utf8")).toBe("intermediate key");
  expect(statSync(join(dir, "root-ca.key")).mode & 0o777).toBe(0o400);
  expect(statSync(files.keyPath).mode & 0o777).toBe(0o400);
  expect(statSync(files.certPath).mode & 0o777).toBe(0o444);
});

test("an existing agent CA key is never overwritten, and the files this run wrote are removed", async () => {
  const dir = scratch();
  const files = {
    rootDir: dir,
    certPath: join(dir, "agent-ca.pem"),
    keyPath: join(dir, "agent-ca.key"),
  };
  writeFileSync(files.keyPath, "the install's key");
  const exit = await run(writeAgentCaFiles(PEMS, files, self));
  expect(Exit.isFailure(exit)).toBe(true);
  expect(readFileSync(files.keyPath, "utf8")).toBe("the install's key");
  for (const name of ["root-ca.key", "root-ca.pem", "agent-ca.pem"])
    expect(() => statSync(join(dir, name))).toThrow();
});

test("runs the panel's CA step and writes a CA the files hold in PEM", async () => {
  const dir = scratch();
  const files = {
    rootDir: dir,
    certPath: join(dir, "agent-ca.pem"),
    keyPath: join(dir, "agent-ca.key"),
  };
  const exit = await run(createAgentCaFiles("Acme Root CA", files, self));
  expect(Exit.isSuccess(exit)).toBe(true);
  expect(readFileSync(files.certPath, "utf8")).toContain("-----BEGIN CERTIFICATE-----");
  expect(readFileSync(files.keyPath, "utf8")).toContain("-----BEGIN PRIVATE KEY-----");
});
