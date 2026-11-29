import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { decodeKekFile, KEK_FILE_MODE } from "@scalia/contracts";
import { Effect, FileSystem, Option, type Path } from "effect";
import { writeKekFile } from "@/init/kek-file";

// The owner the file is given to in these tests: this process's own uid and gid, so no root is needed to chown it.
const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

// Each test works in its own temporary directory, which is removed when the test ends. The key is generated per test and
// never leaves the directory. The directory is 0755, as /etc/scalia is (tmpfiles.d), so the tests that write into it
// directly see the directory the install would find.
const inTempDir = <A>(
  body: (dir: string) => Effect.Effect<A, unknown, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        yield* fs.chmod(dir, 0o755);
        return yield* body(dir);
      }),
    ).pipe(Effect.provide(BunServices.layer)),
  );

const newKek = () => crypto.getRandomValues(new Uint8Array(32));

test("the file the install writes decodes to the same key and is readable by its owner only", async () => {
  const kek = newKek();
  await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = `${dir}/kek`;
      yield* writeKekFile(path, kek, owner);
      const decoded = decodeKekFile(yield* fs.readFileString(path));
      expect(decoded.ok).toBe(true);
      if (decoded.ok) expect(Array.from(decoded.key)).toEqual(Array.from(kek));
      const info = yield* fs.lstat(path);
      expect(info.mode & 0o777).toBe(KEK_FILE_MODE);
      expect(info.uid._tag).toBe("Some");
    }),
  );
});

test("an existing KEK file is refused and left as it was", async () => {
  const kek = newKek();
  await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = `${dir}/kek`;
      yield* writeKekFile(path, kek, owner);
      const before = yield* fs.readFileString(path);
      const refusal = yield* Effect.flip(writeKekFile(path, newKek(), owner));
      expect(refusal.cause).toContain("already exists");
      expect(refusal.fix.length).toBeGreaterThan(0);
      expect(yield* fs.readFileString(path)).toBe(before);
    }),
  );
});

test("a missing directory for the KEK file is created", async () => {
  await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = `${dir}/nested/scalia/kek`;
      yield* writeKekFile(path, newKek(), owner);
      expect(yield* fs.exists(path)).toBe(true);
    }),
  );
});

test("a KEK file that comes out wider than 0400 is refused after the write, and removed", async () => {
  await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = `${dir}/kek`;
      // A file system whose writes land at 0644, whatever mode the write asked for. The post-write check must see it.
      const real = yield* FileSystem.FileSystem;
      const widened = FileSystem.makeNoop({
        ...real,
        writeFileString: (target, data, options) =>
          real
            .writeFileString(target, data, options)
            .pipe(Effect.andThen(real.chmod(target, 0o644))),
      });
      const refusal = yield* Effect.flip(
        writeKekFile(path, newKek(), owner).pipe(
          Effect.provideService(FileSystem.FileSystem, widened),
        ),
      );
      expect(refusal.cause).toContain("readable by other users (mode 644)");
      expect(refusal.fix).toContain("chmod 0400");
      // The refused file was this run's, so it is gone and a rerun is not refused on it.
      expect(yield* fs.exists(path)).toBe(false);
    }),
  );
});

// The panel's user traverses the directory (tmpfiles.d gives /etc/scalia 0755), so a directory this run creates is 0755
// even when the umask of the run would have removed bits from the mode it asked for.
test("a KEK directory this run creates is 0755, whatever the umask", async () => {
  const previous = process.umask(0o077);
  try {
    await inTempDir((dir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* writeKekFile(`${dir}/scalia/kek`, newKek(), owner);
        expect((yield* fs.stat(`${dir}/scalia`)).mode & 0o777).toBe(0o755);
      }),
    );
  } finally {
    process.umask(previous);
  }
});

test("an existing KEK directory with another mode is refused, left as it was, and no file is written", async () => {
  await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = `${dir}/scalia`;
      yield* fs.makeDirectory(directory, { mode: 0o700 });
      yield* fs.chmod(directory, 0o700);
      const path = `${directory}/kek`;
      const refusal = yield* Effect.flip(writeKekFile(path, newKek(), owner));
      expect(refusal.cause).toContain("mode 700, not 755");
      expect(refusal.fix).toContain("chmod 755");
      expect(yield* fs.exists(path)).toBe(false);
      expect((yield* fs.stat(directory)).mode & 0o777).toBe(0o700);
    }),
  );
});

test("a KEK directory that is a symlink is refused, and the file is not written into its target", async () => {
  await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const target = `${dir}/elsewhere`;
      yield* fs.makeDirectory(target, { mode: 0o755 });
      yield* fs.chmod(target, 0o755);
      const directory = `${dir}/scalia`;
      yield* fs.symlink(target, directory);
      const refusal = yield* Effect.flip(writeKekFile(`${directory}/kek`, newKek(), owner));
      expect(refusal.cause).toContain(`${directory} for the KEK file is not a directory`);
      expect(refusal.fix).toContain("Replace it with a real directory");
      expect(yield* fs.exists(`${target}/kek`)).toBe(false);
      expect(yield* fs.readDirectory(target)).toEqual([]);
      expect((yield* fs.stat(target)).mode & 0o777).toBe(0o755);
      // The refusal does not replace the link either.
      expect((yield* fs.lstat(directory)).type).toBe("SymbolicLink");
    }),
  );
});

test("a KEK directory that is a regular file is refused and left as it was", async () => {
  await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = `${dir}/scalia`;
      const path = `${directory}/kek`;
      yield* fs.writeFileString(directory, "not a directory");
      // On a real disk, the existence check of the KEK path itself fails first (ENOTDIR, "cannot be written") because its
      // parent is a file, so the directory check is never reached. The fake answers that one existence check with false,
      // leaving the real file on disk, so the directory check is what refuses. Without the check, the write fails with
      // ENOTDIR and the cause does not name the directory.
      const real = yield* FileSystem.FileSystem;
      const fake = FileSystem.makeNoop({
        ...real,
        exists: (target) => (target === path ? Effect.succeed(false) : real.exists(target)),
      });
      const refusal = yield* Effect.flip(
        writeKekFile(path, newKek(), owner).pipe(
          Effect.provideService(FileSystem.FileSystem, fake),
        ),
      );
      expect(refusal.cause).toContain(`${directory} for the KEK file is not a directory`);
      expect(refusal.fix).toContain("Replace it with a real directory");
      expect(yield* fs.readFileString(directory)).toBe("not a directory");
    }),
  );
});

// The file system fake reports the directory's owner as `uid`, whatever the disk says. A test machine cannot always create a
// directory owned by another account (creating one needs root), so the owner is faked at lstat, which is where the check reads it.
const withDirectoryOwner = (directory: string, uid: Option.Option<number>) =>
  Effect.gen(function* () {
    const real = yield* FileSystem.FileSystem;
    return FileSystem.makeNoop({
      ...real,
      lstat: (target) =>
        real
          .lstat(target)
          .pipe(Effect.map((info) => (target === directory ? { ...info, uid } : info))),
    });
  });

test("a real KEK directory owned by a user other than root or this run's user is refused, and no file is written", async () => {
  await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = `${dir}/scalia`;
      yield* fs.makeDirectory(directory, { mode: 0o755 });
      yield* fs.chmod(directory, 0o755);
      const path = `${directory}/kek`;
      // Neither root nor this run's user.
      const foreignUid = owner.uid === 4242 ? 4243 : 4242;
      const refusal = yield* Effect.flip(
        writeKekFile(path, newKek(), owner).pipe(
          Effect.provideServiceEffect(
            FileSystem.FileSystem,
            withDirectoryOwner(directory, Option.some(foreignUid)),
          ),
        ),
      );
      expect(refusal.cause).toContain(
        `the directory ${directory} for the KEK file is owned by another user`,
      );
      expect(refusal.fix).toContain(`chown root ${directory}`);
      expect(yield* fs.exists(path)).toBe(false);
    }),
  );
});

test("a KEK directory whose owner cannot be read is refused, and no file is written", async () => {
  await inTempDir((dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = `${dir}/scalia`;
      yield* fs.makeDirectory(directory, { mode: 0o755 });
      yield* fs.chmod(directory, 0o755);
      const path = `${directory}/kek`;
      const refusal = yield* Effect.flip(
        writeKekFile(path, newKek(), owner).pipe(
          Effect.provideServiceEffect(
            FileSystem.FileSystem,
            withDirectoryOwner(directory, Option.none()),
          ),
        ),
      );
      expect(refusal.cause).toContain(
        `the directory ${directory} for the KEK file is owned by another user`,
      );
      expect(refusal.fix).toContain(`chown root ${directory}`);
      expect(yield* fs.exists(path)).toBe(false);
    }),
  );
});
