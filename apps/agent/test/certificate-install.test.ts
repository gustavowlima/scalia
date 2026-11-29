import { expect, test } from "bun:test";
import { type AgentOperation, EDGE_CERT_DIR, OPERATION_NAMES } from "@scalia/contracts";
import type { DeliveryBundle } from "@scalia/delivery";
import { deliverToVm, seal, versionAad } from "@scalia/delivery";
import { Effect } from "effect";
import { asResult, decodeRequest, runOperation } from "@/exec/agent-exec";
import { CADDY_CONFIG_PATH, caddyReloadArgv } from "@/exec/caddy";
import { DELIVERY_KEY_NAME, provisionKeyPair } from "@/exec/keys";
import { type CommandAnswer, fakeHost } from "./support/fake-host";
import { fakeVault } from "./support/fake-seal";

// The Caddy CLI runs inside its Podman service (spec os-agnostic-hosts): a reload is `podman exec scalia-caddy caddy ...`.
const isCaddyCli = (argv: ReadonlyArray<string>) =>
  argv.slice(0, 3).join(" ") === "podman exec scalia-caddy";

const HOST = "*.apps.example.com";
// The Caddy file base of the wildcard host (certificateFileBase): wildcard_ for the *.
const BASE = `${EDGE_CERT_DIR}/wildcard_.apps.example.com`;
const CERT_PATH = `${BASE}.crt`;
const KEY_PATH = `${BASE}.key`;
const STAGE_DIR = "/run/scalia/certificate";
const VERSION = 2;
// Markers stand in for the bodies: a refusal or a command line that carries either one would show here.
const CERT_BODY = "-----BEGIN CERTIFICATE-----\nCERTBODY-MARKER-7f3a\n-----END CERTIFICATE-----\n";
const KEY_BODY = "-----BEGIN PRIVATE KEY-----\nKEYBODY-MARKER-91c2\n-----END PRIVATE KEY-----\n";

const bytes = (text: string) => new TextEncoder().encode(text);
const dek = () => crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));

// The VM's delivery key as registration makes and seals it: the public point the panel seals to, and the vault entries.
const edgeKeys = async () => {
  const vault = fakeVault();
  const pair = await Effect.runPromise(
    provisionKeyPair(DELIVERY_KEY_NAME, "ECDH").pipe(Effect.provide(vault.layer)),
  );
  return { publicRaw: pair.publicRaw, sealed: Object.fromEntries(vault.values) };
};

// The bundle the panel seals for one edge: the certificate and key items at one version, under the DEK, then to the edge.
const bundleFor = async (
  publicRaw: string,
  cert = CERT_BODY,
  key = KEY_BODY,
): Promise<DeliveryBundle> => {
  const dekKey = dek();
  const item = async (name: string, value: string) => ({
    name,
    version: VERSION,
    binding: name,
    sealed: await seal(dekKey, bytes(value), versionAad(name, VERSION)),
  });
  return deliverToVm(
    publicRaw,
    [await item(`tls-cert:${HOST}`, cert), await item(`tls-key:${HOST}`, key)],
    dekKey,
  );
};

const install = (bundle: DeliveryBundle): AgentOperation => ({
  op: "certificate.install",
  host: HOST,
  version: VERSION,
  bundle,
});

const run = (op: AgentOperation, host: ReturnType<typeof fakeHost>) =>
  Effect.runPromise(asResult(runOperation(op)).pipe(Effect.provide(host.layer)));

// The refusal of a result that must be one; a success here fails the test.
const refusalOf = (result: Awaited<ReturnType<typeof run>>) => {
  if (result.ok) throw new Error("expected a refusal, got a success");
  return result.error;
};

// Every openssl and caddy answer is a success whose public keys match, unless a test overrides one.
// The caddy group is on the VM (getent prints name:password:gid:members), so its gid is the third field.
const CADDY_GID = 990;
const allOk: CommandAnswer = (argv) =>
  argv[0] === "getent"
    ? { exitCode: 0, output: `caddy:x:${CADDY_GID}:` }
    : { exitCode: 0, output: "PUB", stdout: "PUB" };

test("a certificate sealed for a host opens, is checked, and is written as 0400 files with one Caddy reload", async () => {
  const edge = await edgeKeys();
  const host = fakeHost(allOk, {}, edge.sealed);
  const result = await run(install(await bundleFor(edge.publicRaw)), host);

  expect(result).toEqual({ ok: true, value: "certificate.install" });
  // The certificate and key land as 0440 files of group caddy through a temp file, renamed over the target.
  expect(host.files).toContainEqual([`${CERT_PATH}.tmp`, CERT_BODY]);
  expect(host.files).toContainEqual([`${KEY_PATH}.tmp`, KEY_BODY]);
  expect(host.writtenModes).toContainEqual([`${CERT_PATH}.tmp`, 0o440]);
  expect(host.writtenModes).toContainEqual([`${KEY_PATH}.tmp`, 0o440]);
  expect(host.modes.get(`${CERT_PATH}.tmp`)).toBe(0o440);
  expect(host.modes.get(`${KEY_PATH}.tmp`)).toBe(0o440);
  expect(host.owners).toContainEqual([`${CERT_PATH}.tmp`, 0, CADDY_GID]);
  expect(host.owners).toContainEqual([`${KEY_PATH}.tmp`, 0, CADDY_GID]);
  expect(host.renamed).toContainEqual([`${CERT_PATH}.tmp`, CERT_PATH]);
  expect(host.renamed).toContainEqual([`${KEY_PATH}.tmp`, KEY_PATH]);
  // The directory is 0750 root:caddy, set after it is made, so one left at 0700 by an earlier install is corrected too.
  expect(host.made).toContainEqual([EDGE_CERT_DIR, 0o750]);
  expect(host.modes.get(EDGE_CERT_DIR)).toBe(0o750);
  expect(host.owners).toContainEqual([EDGE_CERT_DIR, 0, CADDY_GID]);
  // The group is looked up by name, with argv only.
  expect(host.calls).toContainEqual(["getent", "group", "caddy"]);
  // The openssl check reads a 0600 staging copy in a 0700 directory, and both are removed afterwards.
  expect(host.made).toContainEqual([STAGE_DIR, 0o700]);
  expect(host.writtenModes).toContainEqual([`${STAGE_DIR}/certificate.pem`, 0o600]);
  expect(host.writtenModes).toContainEqual([`${STAGE_DIR}/key.pem`, 0o600]);
  expect(host.removed).toContain(STAGE_DIR);
  // Caddy is reloaded once, with the same argv caddy.ts gives for the config file.
  const caddy = host.calls.filter((argv) => isCaddyCli(argv));
  expect(caddy).toEqual([[...caddyReloadArgv(CADDY_CONFIG_PATH)]]);
  // The key and the certificate reach files only: no argv carries either body.
  expect(JSON.stringify(host.calls)).not.toContain("MARKER");
});

test("a certificate that does not parse is refused with a fix, and nothing is written to the Caddy directory", async () => {
  const edge = await edgeKeys();
  const host = fakeHost(
    (argv) =>
      argv[0] === "openssl" && argv[1] === "x509" && !argv.includes("-pubkey")
        ? { exitCode: 1, output: "unable to load certificate" }
        : allOk(argv),
    {},
    edge.sealed,
  );
  const refusal = refusalOf(await run(install(await bundleFor(edge.publicRaw)), host));

  expect(refusal.kind).toBe("executor");
  expect(refusal.cause).toContain("as a PEM certificate");
  expect(refusal.fix.length).toBeGreaterThan(0);
  expect(host.files.some(([path]) => path.startsWith(EDGE_CERT_DIR))).toBe(false);
  expect(host.renamed).toEqual([]);
  expect(host.calls.some((argv) => isCaddyCli(argv))).toBe(false);
  expect(JSON.stringify(refusal)).not.toContain("MARKER");
});

test("a key that does not belong to the certificate is refused, and nothing is written to the Caddy directory", async () => {
  const edge = await edgeKeys();
  const host = fakeHost(
    (argv) =>
      argv[0] === "openssl" && argv[1] === "pkey"
        ? { exitCode: 0, output: "OTHER", stdout: "OTHER" }
        : allOk(argv),
    {},
    edge.sealed,
  );
  const refusal = refusalOf(await run(install(await bundleFor(edge.publicRaw)), host));

  expect(refusal.kind).toBe("executor");
  expect(refusal.cause).toContain("is not a private key of its certificate");
  expect(host.renamed).toEqual([]);
  expect(host.calls.some((argv) => isCaddyCli(argv))).toBe(false);
  expect(JSON.stringify(refusal)).not.toContain("MARKER");
});

test("a VM without the caddy group refuses with its cause and fix, and writes nothing under the Caddy directory", async () => {
  const edge = await edgeKeys();
  const host = fakeHost(
    (argv) => (argv[0] === "getent" ? { exitCode: 2, output: "" } : allOk(argv)),
    {},
    edge.sealed,
  );
  const refusal = refusalOf(await run(install(await bundleFor(edge.publicRaw)), host));

  expect(refusal.cause).toContain("the caddy group does not exist on this VM");
  expect(refusal.fix).toContain("sysusers.d");
  expect(host.files.some(([path]) => path.startsWith(EDGE_CERT_DIR))).toBe(false);
  expect(host.renamed).toEqual([]);
  expect(host.calls.some((argv) => isCaddyCli(argv))).toBe(false);
  expect(JSON.stringify(refusal)).not.toContain("MARKER");
});

test("a VM with no delivery key is refused by name, before anything is opened or run", async () => {
  const edge = await edgeKeys();
  const host = fakeHost(allOk, {}, {});
  const refusal = refusalOf(await run(install(await bundleFor(edge.publicRaw)), host));

  expect(refusal.kind).toBe("executor");
  expect(refusal.cause).toContain(DELIVERY_KEY_NAME);
  expect(refusal.fix).toContain("register");
  expect(host.calls).toEqual([]);
  expect(host.files).toEqual([]);
});

test("a bundle sealed to another edge's key is refused as a decrypt failure, with no body in the refusal", async () => {
  const edge = await edgeKeys();
  const other = await edgeKeys();
  const host = fakeHost(allOk, {}, edge.sealed);
  const refusal = refusalOf(await run(install(await bundleFor(other.publicRaw)), host));

  expect(refusal.kind).toBe("executor");
  expect(refusal.cause).toContain("failed authentication");
  expect(host.calls).toEqual([]);
  expect(host.renamed).toEqual([]);
  expect(JSON.stringify(refusal)).not.toContain("MARKER");
});

test("a Caddy refusal puts the previous pair back, so the running edge and the next boot read the same files", async () => {
  const edge = await edgeKeys();
  const host = fakeHost(
    (argv) => (isCaddyCli(argv) ? { exitCode: 1, output: "bad certificate" } : allOk(argv)),
    { [CERT_PATH]: "OLD-CERT", [KEY_PATH]: "OLD-KEY" },
    edge.sealed,
  );
  const refusal = refusalOf(await run(install(await bundleFor(edge.publicRaw)), host));

  expect(refusal.kind).toBe("executor");
  expect(refusal.cause).toContain("kept the running one");
  // The last write to each target is the previous content, after the new one was written.
  const lastCert = host.files.filter(([path]) => path === `${CERT_PATH}.tmp`).at(-1);
  const lastKey = host.files.filter(([path]) => path === `${KEY_PATH}.tmp`).at(-1);
  expect(lastCert).toEqual([`${CERT_PATH}.tmp`, "OLD-CERT"]);
  expect(lastKey).toEqual([`${KEY_PATH}.tmp`, "OLD-KEY"]);
});

test("certificate.install is in the closed list and round-trips through the contract decoder", async () => {
  const edge = await edgeKeys();
  const op = install(await bundleFor(edge.publicRaw));
  expect(OPERATION_NAMES).toContain("certificate.install");
  expect(decodeRequest(JSON.stringify(op))).toEqual({ ok: true, value: op });

  // A host that is not a DNS name is refused before any field reaches a path.
  const bad = decodeRequest(JSON.stringify({ ...op, host: "../etc/passwd" }));
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error.kind).toBe("invalid-operation");
});
