// The panel's schema runner. `bun run db:migrate` (apps/api) applies the migrations of the folder that the database does
// not have yet, in one transaction, and exits 0. It exits 1 with the cause and the fix when it cannot. The panel checks
// the same list at start (pendingMigrations, called from index.ts) and refuses to serve while any is pending.
//
// The folder is SCALIA_MIGRATIONS_DIR, or the migrations next to this file (a source checkout). The journal is the
// drizzle table drizzle.__drizzle_migrations, the one drizzle-kit writes, and down.ts reverts from the same table.
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { Config, Console, Effect, Layer, Option, Path, Schema } from "effect";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";

// Every refusal carries cause and fix, like TelemetryConfigError (otel.ts).
export class MigrationError extends Schema.TaggedError<MigrationError>()("MigrationError", {
  cause: Schema.String,
  fix: Schema.String,
}) {}

const MIGRATIONS_FIX =
  "Fix the cause named above, then run `bun run db:migrate` in apps/api with SCALIA_DB_URL set";

const MigrationsDirFromEnv = Config.option(Config.NonEmptyString("SCALIA_MIGRATIONS_DIR"));

export const migrationsFolder = Effect.gen(function* () {
  const configured = yield* MigrationsDirFromEnv;
  if (Option.isSome(configured)) return configured.value;
  const path = yield* Path.Path;
  return path.join(import.meta.dir, "migrations");
});

// The names of the migrations in the folder that the database has not recorded, in order. The drizzle reader is the same
// one the migrator uses, so the check and the run cannot disagree about the list.
export const pendingMigrations = (folder: string) =>
  Effect.gen(function* () {
    const local = yield* Effect.try({
      try: () => readMigrationFiles({ migrationsFolder: folder }),
      catch: () =>
        new MigrationError({
          cause: `the migrations cannot be read from ${folder}`,
          fix: "Set SCALIA_MIGRATIONS_DIR to the folder that holds the migrations (apps/api/src/db/migrations in a checkout)",
        }),
    });
    const db = yield* makePanelDrizzle;
    const journal = yield* db.execute<{ present: string | null }>(
      sql`select to_regclass('drizzle.__drizzle_migrations')::text as present`,
    );
    const recorded =
      journal.rows[0]?.present == null
        ? new Set<string | null>()
        : new Set(
            (yield* db.execute<{ name: string | null }>(
              sql`select name from drizzle.__drizzle_migrations`,
            )).rows.map((row) => row.name),
          );
    return local.filter((migration) => !recorded.has(migration.name)).map((m) => m.name ?? "");
  }).pipe(
    // The raw error goes to the command's log; the refusal the operator reads carries only the fixed cause and fix.
    Effect.tapError((error) =>
      error instanceof MigrationError
        ? Effect.void
        : Effect.logError("the migration journal could not be read", error),
    ),
    Effect.mapError((error) =>
      error instanceof MigrationError
        ? error
        : new MigrationError({
            cause: "the migration journal could not be read",
            fix: "Check that SCALIA_DB_URL points to the panel database and that the database is reachable",
          }),
    ),
  );

// Applies the pending migrations and returns their names (empty when none was pending). The migrator runs them in one
// transaction, so a failing migration leaves none of the pending set applied.
export const applyMigrations = (folder: string) =>
  Effect.gen(function* () {
    const pending = yield* pendingMigrations(folder);
    if (pending.length === 0) return pending;
    const db = yield* makePanelDrizzle;
    yield* migrate(db, { migrationsFolder: folder }).pipe(
      Effect.tapError((error) => Effect.logError("the migrations did not apply", error)),
      Effect.mapError(
        () =>
          new MigrationError({
            cause: `the migrations did not apply, none of ${pending.length} pending migration(s) is in the database`,
            fix: MIGRATIONS_FIX,
          }),
      ),
    );
    return pending;
  });

const main = Effect.gen(function* () {
  const folder = yield* migrationsFolder;
  const applied = yield* applyMigrations(folder);
  if (applied.length === 0) yield* Console.log("schema is up to date: no migration was pending");
  else yield* Console.log(`applied ${applied.length} migration(s): ${applied.join(", ")}`);
});

// The refusal line, with the cause and the fix, then exit 1.
const refuse = (cause: string, fix: string): never => {
  process.stderr.write(`scalia db: refusing to migrate: ${cause}\n  fix: ${fix}\n`);
  process.exit(1);
};

if (import.meta.main) {
  // Checked before the layer is built: a missing URL would otherwise surface as a config error from the database layer.
  if (!process.env.SCALIA_DB_URL?.trim())
    refuse(
      "SCALIA_DB_URL is not set",
      "Set SCALIA_DB_URL to the Postgres URL of the panel database, then run the command again",
    );
  BunRuntime.runMain(
    main.pipe(
      Effect.provide(Layer.mergeAll(BunServices.layer, PanelDbLive)),
      Effect.matchEffect({
        onFailure: (error) =>
          error instanceof MigrationError
            ? Effect.sync(() => refuse(error.cause, error.fix))
            : Effect.logError("the migration run stopped with an unexpected error", error).pipe(
                Effect.andThen(
                  Effect.sync(() =>
                    refuse(
                      "the migration run stopped with an unexpected error",
                      "Check that SCALIA_DB_URL points to the panel database and that the database is reachable, then run the command again",
                    ),
                  ),
                ),
              ),
        onSuccess: () => Effect.void,
      }),
    ),
  );
}
