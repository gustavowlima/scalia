import { expect, test } from "bun:test";
import type { KeyBytes } from "@/crypto/envelope";
import { generateKey, open, seal, unwrapDek, wrapDek } from "@/crypto/envelope";
import type { ProjectKeyRecord, SecretVersionRow } from "@/crypto/rotation";
import {
  assertValuesUntouched,
  currentKekVersion,
  DekUnwrapFailed,
  NoKekVersion,
  planKekRotation,
  RotationNotForward,
  rewrapProjectKey,
  SecretValuesChanged,
} from "@/crypto/rotation";

const bytes = (s: string) => new TextEncoder().encode(s);

// Returns what the callee threw; fails the test if it did not throw.
const thrownBy = async (run: () => unknown): Promise<unknown> => {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a refusal, got none");
};

const projectKeyAt = async (
  kek: KeyBytes,
  kekVersion: number,
  id = "pk-1",
): Promise<{ projectKey: ProjectKeyRecord; dek: KeyBytes }> => {
  const dek = generateKey();
  const wrappedDek = await wrapDek(kek, dek);
  return { projectKey: { id, projectId: "proj-1", version: 1, wrappedDek, kekVersion }, dek };
};

test("currentKekVersion picks the highest version and refuses an empty list", async () => {
  expect(currentKekVersion([{ version: 1 }, { version: 3 }, { version: 2 }])).toBe(3);
  const error = await thrownBy(() => currentKekVersion([]));
  expect(error).toBeInstanceOf(NoKekVersion);
  expect((error as NoKekVersion).fix).not.toBe("");
});

test("rewrapProjectKey produces a record that unwraps with the new KEK to the same DEK", async () => {
  const oldKek = generateKey();
  const newKek = generateKey();
  const { projectKey, dek } = await projectKeyAt(oldKek, 1);
  const rewrapped = await rewrapProjectKey({ projectKey, oldKek, newKek, newKekVersion: 2 });
  expect(rewrapped.kekVersion).toBe(2);
  expect(await unwrapDek(newKek, rewrapped.wrappedDek)).toEqual(dek);
});

test("a wrong old KEK is refused and the error text carries no DEK bytes", async () => {
  const { projectKey, dek } = await projectKeyAt(generateKey(), 1);
  const error = await thrownBy(() =>
    rewrapProjectKey({
      projectKey,
      oldKek: generateKey(),
      newKek: generateKey(),
      newKekVersion: 2,
    }),
  );
  expect(error).toBeInstanceOf(DekUnwrapFailed);
  const refusal = error as DekUnwrapFailed;
  const text = [refusal.message, refusal.cause, refusal.fix, JSON.stringify(refusal)].join("\n");
  expect(refusal.fix).not.toBe("");
  expect(text).not.toContain(dek.toHex());
  expect(text).not.toContain(dek.toBase64());
});

test("a non-increasing newKekVersion is refused", async () => {
  const kek = generateKey();
  const { projectKey } = await projectKeyAt(kek, 2);
  for (const newKekVersion of [2, 1]) {
    const error = await thrownBy(() =>
      rewrapProjectKey({ projectKey, oldKek: kek, newKek: generateKey(), newKekVersion }),
    );
    expect(error).toBeInstanceOf(RotationNotForward);
    expect((error as RotationNotForward).fix).not.toBe("");
  }
});

test("planKekRotation lists only keys below the new version, sorted by id", async () => {
  const kek = generateKey();
  const keys = [
    (await projectKeyAt(kek, 1, "pk-b")).projectKey,
    (await projectKeyAt(kek, 3, "pk-c")).projectKey,
    (await projectKeyAt(kek, 2, "pk-a")).projectKey,
    (await projectKeyAt(kek, 1, "pk-d")).projectKey,
  ];
  const keks = [{ version: 1 }, { version: 2 }, { version: 3 }];
  const plan = planKekRotation({ projectKeys: keys, keks, newKekVersion: 3 });
  expect(plan).toEqual({
    newKekVersion: 3,
    rewrap: [
      { projectKeyId: "pk-a", fromKekVersion: 2 },
      { projectKeyId: "pk-b", fromKekVersion: 1 },
      { projectKeyId: "pk-d", fromKekVersion: 1 },
    ],
  });
  expect(JSON.stringify(plan)).not.toContain(keys[0]?.wrappedDek.ciphertext ?? "");
});

test("planKekRotation is deterministic regardless of input order", async () => {
  const kek = generateKey();
  const keys = [
    (await projectKeyAt(kek, 1, "pk-x")).projectKey,
    (await projectKeyAt(kek, 2, "pk-y")).projectKey,
    (await projectKeyAt(kek, 1, "pk-z")).projectKey,
  ];
  const keks = [{ version: 2 }];
  const forward = planKekRotation({ projectKeys: keys, keks, newKekVersion: 2 });
  const again = planKekRotation({ projectKeys: keys, keks, newKekVersion: 2 });
  const reversed = planKekRotation({ projectKeys: [...keys].reverse(), keks, newKekVersion: 2 });
  expect(again).toEqual(forward);
  expect(reversed).toEqual(forward);
});

test("planKekRotation refuses a target KEK that is not loaded or is below the loaded one", () => {
  const keks = [{ version: 1 }, { version: 2 }];
  const unknown = () => planKekRotation({ projectKeys: [], keks, newKekVersion: 5 });
  const older = () => planKekRotation({ projectKeys: [], keks, newKekVersion: 1 });
  expect(unknown).toThrow(NoKekVersion);
  expect(older).toThrow(RotationNotForward);
});

test("assertValuesUntouched passes for equal rows and fails when one ciphertext changes", async () => {
  const dek = generateKey();
  const sealed = await seal(dek, bytes("s3cret"));
  const before: SecretVersionRow[] = [{ id: "sv-1", ...sealed }];

  // A rewrap only touches project_key, so the secret rows come out equal.
  const kek = generateKey();
  const { projectKey } = await projectKeyAt(kek, 1);
  await rewrapProjectKey({ projectKey, oldKek: kek, newKek: generateKey(), newKekVersion: 2 });
  expect(() => assertValuesUntouched(before, [...before])).not.toThrow();

  const otherCiphertext = await seal(dek, bytes("other"));
  const changed: SecretVersionRow[] = [
    { id: "sv-1", ...sealed, ciphertext: otherCiphertext.ciphertext },
  ];
  const error = await thrownBy(() => assertValuesUntouched(before, changed));
  expect(error).toBeInstanceOf(SecretValuesChanged);
  expect((error as SecretValuesChanged).cause).toContain("sv-1");

  // The original ciphertext still opens with the same DEK.
  expect(new TextDecoder().decode(await open(dek, sealed))).toBe("s3cret");
});
