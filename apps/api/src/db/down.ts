import { BunFileSystem, BunPath, BunRuntime } from "@effect/platform-bun";
import { Console, Effect, FileSystem, Layer, Path } from "effect";

// Reverts the most recent migration by running its hand-written down.sql in one transaction.
const revertLatest = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const migrationsDir = path.join(import.meta.dir, "migrations");

  const entries = (yield* fs.readDirectory(migrationsDir)).sort();
  const latest = entries.at(-1);
  if (latest === undefined) return yield* Effect.die("No migrations found");

  const url = process.env.SCALIA_DB_URL;
  if (url === undefined || url === "") return yield* Effect.die("SCALIA_DB_URL is not set");

  const script = yield* fs.readFileString(path.join(migrationsDir, latest, "down.sql"));
  yield* Effect.promise(async () => {
    const sql = new Bun.SQL(url);
    try {
      // One transaction: either the whole down runs or nothing does.
      await sql.begin(async (tx) => {
        await tx.unsafe(script);
      });
    } finally {
      await sql.close();
    }
  });
  yield* Console.log(`reverted ${latest}`);
});

BunRuntime.runMain(
  revertLatest.pipe(Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer))),
);
