import { expect, test } from "bun:test";
import { NotFound, ValidationError } from "@scalia/contracts";
import type { KeyBytes } from "@/crypto/envelope";
import { generateKey, seal } from "@/crypto/envelope";
import type { DeliveryBundle } from "@/secrets/deliver";
import { deliverToVm, openDelivery, redactionValues } from "@/secrets/deliver";
import { canRevealSecret, REVEAL_MFA_WINDOW_MS } from "@/secrets/policy";
import type { SecretHead } from "@/secrets/release";
import { resolveReleaseSecrets } from "@/secrets/release";
import type { SecretRecord, SecretScope, SecretVersion } from "@/secrets/versions";
import {
  createSecretVersion,
  deleteSecret,
  readSecretValue,
  readVersionForAudit,
  versionAad,
} from "@/secrets/versions";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

const PROD: SecretScope = { serviceId: "svc-1", environmentId: "prod" };
const PREVIEW: SecretScope = { serviceId: "svc-1", environmentId: "preview-42" };

const record = (scope: SecretScope, name: string, versions: SecretVersion[]): SecretRecord => ({
  scope,
  name,
  deleted: false,
  versions,
});

test("versions count up from 1 and each one opens to its own plaintext", async () => {
  const dek = generateKey();
  const v1 = await createSecretVersion([], dek, bytes("first-value"), "svc/env/TEST");
  const v2 = await createSecretVersion([v1], dek, bytes("second-value"), "svc/env/TEST");
  const v3 = await createSecretVersion([v1, v2], dek, bytes("third-value"), "svc/env/TEST");
  expect([v1.version, v2.version, v3.version]).toEqual([1, 2, 3]);

  const secret = record(PROD, "DB_URL", [v1, v2, v3]);
  expect(text(await readSecretValue(secret, 1, dek))).toBe("first-value");
  expect(text(await readSecretValue(secret, 2, dek))).toBe("second-value");
  expect(text(await readSecretValue(secret, 3, dek))).toBe("third-value");
});

test("a deleted secret refuses a normal read but its older versions stay readable for audit", async () => {
  const dek = generateKey();
  const v1 = await createSecretVersion([], dek, bytes("kept-value"), "svc/env/TEST");
  const deleted = deleteSecret(record(PROD, "API_KEY", [v1]));

  await expect(readSecretValue(deleted, 1, dek)).rejects.toBeInstanceOf(NotFound);
  expect(text(await readVersionForAudit(deleted, 1, dek))).toBe("kept-value");
});

test("a read of a version that does not exist is refused", async () => {
  const dek = generateKey();
  const v1 = await createSecretVersion([], dek, bytes("only-one"), "svc/env/TEST");
  await expect(readSecretValue(record(PROD, "X", [v1]), 9, dek)).rejects.toBeInstanceOf(NotFound);
});

const heads: SecretHead[] = [
  { scope: PROD, name: "DB_URL", deleted: false, currentVersion: 7 },
  { scope: PREVIEW, name: "FEATURE_FLAG", deleted: false, currentVersion: 1 },
  { scope: PROD, name: "OLD", deleted: true, currentVersion: 2 },
];

test("a preview scope cannot resolve a production secret", () => {
  expect(() => resolveReleaseSecrets(PREVIEW, ["DB_URL"], heads)).toThrow(NotFound);
});

test("a preview resolves only its own scope and never inherits the production version", () => {
  expect(resolveReleaseSecrets(PROD, ["DB_URL"], heads)).toEqual({ DB_URL: 7 });
  expect(resolveReleaseSecrets(PREVIEW, ["FEATURE_FLAG"], heads)).toEqual({ FEATURE_FLAG: 1 });
  expect(() => resolveReleaseSecrets(PREVIEW, ["DB_URL"], heads)).toThrow(NotFound);
});

// T059: a release pins the version current at its creation. A new version later moves new releases only; the old release
// still opens the value it was deployed with.
test("an old release keeps its pinned version after a new version is written", async () => {
  const dek = generateKey();
  const v1 = await createSecretVersion([], dek, bytes("value-at-release-1"), "svc/env/DB_URL");
  const oldRelease = resolveReleaseSecrets(
    PROD,
    ["DB_URL"],
    [{ scope: PROD, name: "DB_URL", deleted: false, currentVersion: v1.version }],
  );
  const v2 = await createSecretVersion([v1], dek, bytes("value-at-release-2"), "svc/env/DB_URL");
  const newRelease = resolveReleaseSecrets(
    PROD,
    ["DB_URL"],
    [{ scope: PROD, name: "DB_URL", deleted: false, currentVersion: v2.version }],
  );
  expect(oldRelease).toEqual({ DB_URL: 1 });
  expect(newRelease).toEqual({ DB_URL: 2 });

  const secret = record(PROD, "DB_URL", [v1, v2]);
  expect(text(await readSecretValue(secret, oldRelease.DB_URL ?? 0, dek))).toBe(
    "value-at-release-1",
  );
  expect(text(await readSecretValue(secret, newRelease.DB_URL ?? 0, dek))).toBe(
    "value-at-release-2",
  );
});

test("a deleted secret cannot be pinned", () => {
  expect(() => resolveReleaseSecrets(PROD, ["OLD"], heads)).toThrow(NotFound);
});

test("reveal is refused for a viewer even with fresh MFA", () => {
  const decision = canRevealSecret({ role: "viewer", recentMfaAt: new Date() }, new Date());
  expect(decision.allowed).toBe(false);
  expect(decision.refusal?.reason).toBe("ROLE_NOT_PERMITTED");
});

test("reveal is refused for a deployer, who has no reveal grant", () => {
  const now = new Date();
  expect(canRevealSecret({ role: "deployer", recentMfaAt: now }, now).allowed).toBe(false);
});

test("reveal is allowed for secret-reader within 15 minutes of MFA", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  const mfa = new Date(now.getTime() - 14 * 60 * 1000);
  const decision = canRevealSecret({ role: "secret-reader", recentMfaAt: mfa }, now);
  expect(decision.allowed).toBe(true);
  expect(decision.refusal).toBeNull();
  expect(decision.mfaAgeSeconds).toBe(14 * 60);
  expect(decision.evaluatedAt).toBe(now.toISOString());
});

test("reveal is refused after 15 minutes of MFA", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  const mfa = new Date(now.getTime() - REVEAL_MFA_WINDOW_MS - 1000);
  const decision = canRevealSecret({ role: "secret-reader", recentMfaAt: mfa }, now);
  expect(decision.allowed).toBe(false);
  expect(decision.refusal?.reason).toBe("MFA_STALE");
  expect(decision.refusal?.fix.length).toBeGreaterThan(0);
});

test("reveal is refused when no MFA is recorded", () => {
  const decision = canRevealSecret({ role: "owner", recentMfaAt: null }, new Date());
  expect(decision.allowed).toBe(false);
  expect(decision.refusal?.reason).toBe("MFA_MISSING");
});

const vmKeyPair = () =>
  crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);

const publicKeyBase64 = async (pair: CryptoKeyPair) =>
  new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)).toBase64();

const sealedSecrets = async (dek: KeyBytes) => [
  {
    name: "DB_URL",
    version: 3,
    binding: "svc/env/DB_URL",
    sealed: await seal(
      dek,
      bytes("postgres://user:hunter2@db/app"),
      versionAad("svc/env/DB_URL", 3),
    ),
  },
  {
    name: "SHORT",
    version: 1,
    binding: "svc/env/SHORT",
    sealed: await seal(dek, bytes("abc"), versionAad("svc/env/SHORT", 1)),
  },
];

test("a delivered bundle opens only with the matching VM private key", async () => {
  const dek = generateKey();
  const vm = await vmKeyPair();
  const bundle = await deliverToVm(await publicKeyBase64(vm), await sealedSecrets(dek), dek);

  const opened = await openDelivery(vm.privateKey, bundle);
  expect(opened).toEqual([
    { name: "DB_URL", version: 3, value: "postgres://user:hunter2@db/app" },
    { name: "SHORT", version: 1, value: "abc" },
  ]);

  const other = await vmKeyPair();
  await expect(openDelivery(other.privateKey, bundle)).rejects.toBeInstanceOf(ValidationError);
});

test("a tampered bundle is rejected", async () => {
  const dek = generateKey();
  const vm = await vmKeyPair();
  const bundle = await deliverToVm(await publicKeyBase64(vm), await sealedSecrets(dek), dek);

  const [first, ...rest] = bundle.items;
  if (!first) throw new Error("the test bundle has no items");
  const ciphertext = Uint8Array.fromBase64(first.ciphertext);
  ciphertext[0] = (ciphertext[0] ?? 0) ^ 0xff;
  const tampered: DeliveryBundle = {
    ...bundle,
    items: [{ ...first, ciphertext: ciphertext.toBase64() }, ...rest],
  };
  await expect(openDelivery(vm.privateKey, tampered)).rejects.toBeInstanceOf(ValidationError);
});

test("each delivery uses a fresh ephemeral key", async () => {
  const dek = generateKey();
  const vm = await vmKeyPair();
  const pub = await publicKeyBase64(vm);
  const secrets = await sealedSecrets(dek);
  const first = await deliverToVm(pub, secrets, dek);
  const second = await deliverToVm(pub, secrets, dek);
  expect(first.ephemeralPublicKey).not.toBe(second.ephemeralPublicKey);
});

test("redaction lists only this VM's values of at least 6 characters, longest first", async () => {
  const dek = generateKey();
  const vm = await vmKeyPair();
  const secrets = [
    {
      name: "A",
      version: 1,
      binding: "svc/env/A",
      sealed: await seal(dek, bytes("short"), versionAad("svc/env/A", 1)),
    },
    {
      name: "B",
      version: 1,
      binding: "svc/env/B",
      sealed: await seal(dek, bytes("a-much-longer-value"), versionAad("svc/env/B", 1)),
    },
    {
      name: "C",
      version: 1,
      binding: "svc/env/C",
      sealed: await seal(dek, bytes("medium"), versionAad("svc/env/C", 1)),
    },
    {
      name: "D",
      version: 1,
      binding: "svc/env/D",
      sealed: await seal(dek, bytes("abc"), versionAad("svc/env/D", 1)),
    },
  ];
  const bundle = await deliverToVm(await publicKeyBase64(vm), secrets, dek);
  const opened = await openDelivery(vm.privateKey, bundle);
  expect(redactionValues(opened)).toEqual(["a-much-longer-value", "medium"]);
});
