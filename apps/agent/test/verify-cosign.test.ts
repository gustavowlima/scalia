import { expect, test } from "bun:test";
import { Effect } from "effect";
import { CosignFailure, cosignCheck } from "@/exec/verify-image";
import { fakeHost } from "./support/fake-host";

const digest = `registry.internal/app@sha256:${"b".repeat(64)}`;
const PEM = "-----BEGIN PUBLIC KEY-----\nMFkw\n-----END PUBLIC KEY-----\n";

// `output` is what cosign prints: "no matching signatures" is its answer for a key that did not sign the digest.
const checkWith = (exitCode: number, reference = digest, output = "") => {
  const host = fakeHost(() => ({ exitCode, output }));
  const outcome = Effect.runPromise(
    Effect.result(cosignCheck(reference, PEM)).pipe(Effect.provide(host.layer)),
  );
  return { host, outcome };
};

test("cosign runs with argv only, against the digest, with the key staged in tmpfs and removed after", async () => {
  const { host, outcome } = checkWith(0);
  expect(await outcome).toMatchObject({ _tag: "Success", success: true });
  expect(host.calls).toHaveLength(1);
  const [argv] = host.calls;
  expect(argv?.slice(0, 2)).toEqual(["cosign", "verify"]);
  expect(argv?.[2]).toBe("--key");
  expect(argv?.[3]).toMatch(/^\/run\/scalia\/keys\/.+\.pub$/);
  expect(argv?.slice(4)).toEqual(["--insecure-ignore-tlog=true", digest]);
  expect(host.files).toEqual([[argv?.[3] ?? "", PEM]]);
  expect(host.removed).toEqual([argv?.[3] ?? ""]);
});

test("exit 1 from cosign with 'no matching signatures' is 'not signed by this key', not an error", async () => {
  const { outcome } = checkWith(1, digest, "Error: no matching signatures:");
  expect(await outcome).toMatchObject({ _tag: "Success", success: false });
});

test("exit 1 from cosign without that answer is a failed check (a registry or auth error), not a 'no'", async () => {
  const { outcome } = checkWith(
    1,
    digest,
    "Error: GET https://registry.internal/v2/app/manifests/sha256:x: UNAUTHORIZED",
  );
  const result = await outcome;
  expect(result._tag).toBe("Failure");
  if (result._tag === "Failure") {
    expect(result.failure).toBeInstanceOf(CosignFailure);
    expect(result.failure.message).toMatch(/could not read the signatures/);
    expect(result.failure.fix).toMatch(/registry/);
  }
});

test("a cosign that cannot start is an error, so the verifier reports it rather than trusting nothing", async () => {
  const { outcome } = checkWith(-1);
  const result = await outcome;
  expect(result._tag).toBe("Failure");
  if (result._tag === "Failure") expect(result.failure.fix).toMatch(/install cosign/);
});

test("a tag is refused by the check itself, and cosign is never called", async () => {
  const { host, outcome } = checkWith(0, "registry.internal/app:latest");
  expect((await outcome)._tag).toBe("Failure");
  expect(host.calls).toEqual([]);
});

test("the key file is removed even when cosign fails", async () => {
  const { host, outcome } = checkWith(1, digest, "Error: no matching signatures:");
  await outcome;
  expect(host.removed).toHaveLength(1);
  expect(host.removed[0]).toMatch(/\.pub$/);
});
