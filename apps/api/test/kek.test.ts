import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { decodeKekFile, encodeKekFile, KEK_FILE_MODE, kekFileModeProblem } from "@scalia/contracts";
import { Effect, FileSystem, type Path } from "effect";
import { KekUnavailable, KeyEncryptionKey, kekOwnerProblem, loadKekFile } from "@/crypto/kek";

// Each test works in its own temporary directory, removed when the test ends. The key is generated per test.
const newKek = () => crypto.getRandomValues(new Uint8Array(32));

const inTempDir = <A, E>(
  body: (dir: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
): Promise<A> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        return yield* body(yield* fs.makeTempDirectoryScoped());
      }),
    ).pipe(Effect.provide(BunServices.layer)),
  );

// Writes a file with the given mode (chmod, so the umask does not change it) and returns its path.
const writeFile = (dir: string, name: string, text: string, mode: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = `${dir}/${name}`;
    yield* fs.writeFileString(path, text);
    yield* fs.chmod(path, mode);
    return path;
  });

test("the KEK file format round-trips the key and refuses anything else", () => {
  const kek = newKek();
  const decoded = decodeKekFile(encodeKekFile(kek));
  expect(decoded.ok).toBe(true);
  if (decoded.ok) expect(Array.from(decoded.key)).toEqual(Array.from(kek));

  expect(decodeKekFile(encodeKekFile(kek).replace("scalia-kek v1", "other"))).toMatchObject({
    ok: false,
  });
  expect(decodeKekFile(`scalia-kek v1\n${new Uint8Array(31).toBase64()}\n`)).toMatchObject({
    ok: false,
  });
  expect(decodeKekFile("scalia-kek v1\n!!!\n")).toMatchObject({ ok: false });
  expect(decodeKekFile(`${encodeKekFile(kek)}trailer\n`)).toMatchObject({ ok: false });
});

test("a KEK file readable by other users is refused, and a private one is accepted", () => {
  expect(kekFileModeProblem(0o400)).toBeUndefined();
  // Old value: 0o600 was accepted. The owner may not write the key file, so 0o600 is refused too (changed with the owner check).
  expect(kekFileModeProblem(0o600)).toContain("writable by its owner");
  expect(kekFileModeProblem(0o640)).toContain("readable by other users");
  expect(kekFileModeProblem(0o404)).toContain("readable by other users");
  expect(KEK_FILE_MODE).toBe(0o400);
});

test("the loader returns the key of a private KEK file", async () => {
  const kek = newKek();
  const loaded = await inTempDir((dir) =>
    Effect.gen(function* () {
      const path = yield* writeFile(dir, "kek", encodeKekFile(kek), KEK_FILE_MODE);
      return yield* loadKekFile(path);
    }),
  );
  expect(Array.from(loaded)).toEqual(Array.from(kek));
});

test("a missing KEK file is refused with the path, the cause and the fix", async () => {
  const refusal = await inTempDir((dir) => Effect.flip(loadKekFile(`${dir}/absent`)));
  expect(refusal).toBeInstanceOf(KekUnavailable);
  expect(refusal.cause).toContain("absent");
  expect(refusal.fix).toContain("scalia init");
});

test("a KEK file readable by other users is refused with the chmod fix", async () => {
  const refusal = await inTempDir((dir) =>
    Effect.gen(function* () {
      const path = yield* writeFile(dir, "kek", encodeKekFile(newKek()), 0o644);
      return yield* Effect.flip(loadKekFile(path));
    }),
  );
  expect(refusal.cause).toContain("readable by other users");
  expect(refusal.fix).toContain("chmod 0400");
});

test("a KEK file the owner can write is refused with the chmod fix", async () => {
  const refusal = await inTempDir((dir) =>
    Effect.gen(function* () {
      const path = yield* writeFile(dir, "kek", encodeKekFile(newKek()), 0o600);
      return yield* Effect.flip(loadKekFile(path));
    }),
  );
  expect(refusal.cause).toContain("writable by its owner");
  expect(refusal.fix).toContain("chmod 0400");
});

test("a symbolic link to a private KEK file is refused, not followed", async () => {
  const refusal = await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const target = yield* writeFile(dir, "kek", encodeKekFile(newKek()), KEK_FILE_MODE);
      yield* fs.symlink(target, `${dir}/link`);
      return yield* Effect.flip(loadKekFile(`${dir}/link`));
    }),
  );
  expect(refusal).toBeInstanceOf(KekUnavailable);
  expect(refusal.cause).toContain("is a symbolic link");
  expect(refusal.fix).toContain("not at a link to it");
});

test("a KEK file owned by another uid is refused, and the owner that matches is accepted", () => {
  expect(kekOwnerProblem(1000, 1000)).toBeUndefined();
  expect(kekOwnerProblem(0, 1000)).toBe(
    "the KEK file is owned by uid 0, but the panel runs as uid 1000",
  );
  expect(kekOwnerProblem(undefined, 1000)).toContain("cannot be read");
  expect(kekOwnerProblem(1000, undefined)).toContain("no user id");
});

test("a directory in place of the KEK file is refused", async () => {
  const refusal = await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(`${dir}/kek`);
      return yield* Effect.flip(loadKekFile(`${dir}/kek`));
    }),
  );
  expect(refusal.cause).toContain("not a regular file");
});

test("the KEK layer provides the key for a good file and refuses to build for a bad one", async () => {
  const kek = newKek();
  const provided = await inTempDir((dir) =>
    Effect.gen(function* () {
      const path = yield* writeFile(dir, "kek", encodeKekFile(kek), KEK_FILE_MODE);
      return yield* KeyEncryptionKey.pipe(Effect.provide(KeyEncryptionKey.fromFile(path)));
    }),
  );
  expect(Array.from(provided.key)).toEqual(Array.from(kek));

  const refused = await inTempDir((dir) =>
    Effect.flip(KeyEncryptionKey.pipe(Effect.provide(KeyEncryptionKey.fromFile(`${dir}/absent`)))),
  );
  expect(refused).toBeInstanceOf(KekUnavailable);
});
