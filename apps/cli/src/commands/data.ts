import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { PanelService } from "@/client";
import { confirmDestructive } from "@/commands/confirm";
import { emit, runCommand } from "@/commands/output";
import { dbTunnel } from "@/commands/tunnel";
import { requireIsoTime } from "@/commands/validate";

const yesFlag = Flag.Boolean("yes").pipe(
  Flag.withDescription("Skip the confirmation prompt"),
  Flag.withDefault(false),
);

const storageConnect = Command.make(
  "connect",
  {
    name: Argument.String("name"),
    endpoint: Flag.String("endpoint").pipe(Flag.withDescription("Object storage endpoint URL")),
    bucket: Flag.String("bucket").pipe(Flag.withDescription("Bucket name")),
    region: Flag.String("region").pipe(
      Flag.withDefault("us-east-1"),
      Flag.withDescription("Bucket region"),
    ),
    credential: Flag.String("credential").pipe(
      Flag.withDescription(
        'Organization secret whose value is {"accessKeyId": "…", "secretAccessKey": "…"}',
      ),
    ),
    prefix: Flag.optional(
      Flag.String("prefix").pipe(Flag.withDescription("Folder in the bucket for the backups")),
    ),
    noObjectLock: Flag.Boolean("no-object-lock").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "The bucket has no Object Lock (backups can then be deleted by the credential)",
      ),
    ),
  },
  ({ name, endpoint, bucket, region, credential, prefix, noObjectLock }) =>
    runCommand("storage connect", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const storage = yield* client.connectStorage({
          name,
          endpoint,
          bucket,
          region,
          credentialSecretName: credential,
          objectLock: !noObjectLock,
          prefix: Option.getOrUndefined(prefix),
        });
        yield* emit(json, "storage connect", { storage }, [`Connected storage ${storage.name}.`]);
      }),
    ),
).pipe(Command.withDescription("Connect an object storage bucket."));

const storageList = Command.make("list", {}, () =>
  runCommand("storage list", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const storages = yield* client.listStorage();
      yield* emit(
        json,
        "storage list",
        { storages },
        storages.length === 0
          ? ["No storage connected."]
          : storages.map((s) => `${s.name}  ${s.endpoint}  ${s.bucket}`),
      );
    }),
  ),
).pipe(Command.withDescription("List connected storage."));

const storageRemove = Command.make(
  "remove",
  { name: Argument.String("name"), yes: yesFlag },
  ({ name, yes }) =>
    runCommand("storage remove", (json) =>
      Effect.gen(function* () {
        yield* confirmDestructive(`remove storage ${name}`, yes);
        const client = yield* PanelService;
        yield* client.removeStorage({ name });
        yield* emit(json, "storage remove", { name }, [`Removed storage ${name}.`]);
      }),
    ),
).pipe(Command.withDescription("Disconnect a storage bucket. Asks for confirmation first."));

export const storage = Command.make("storage").pipe(
  Command.withDescription("Manage object storage."),
  Command.withSubcommands([storageConnect, storageList, storageRemove]),
);

const dbCreate = Command.make(
  "create",
  {
    env: Flag.String("env").pipe(Flag.withDescription("Environment, as <project>/<environment>")),
    version: Flag.String("version").pipe(
      Flag.withDefault("18"),
      Flag.withDescription("PostgreSQL major version"),
    ),
    size: Flag.String("size").pipe(Flag.withDefault("small"), Flag.withDescription("Size class")),
    storage: Flag.optional(
      Flag.String("storage").pipe(
        Flag.withDescription("Storage connection for the backups (required outside preview)"),
      ),
    ),
  },
  ({ env, version, size, storage }) =>
    runCommand("db create", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const db = yield* client.createDatabase({
          env,
          version,
          sizeClass: size,
          storage: Option.getOrUndefined(storage),
        });
        yield* emit(json, "db create", { database: db }, [
          `Created database ${db.id} (${db.status}).`,
        ]);
      }),
    ),
).pipe(Command.withDescription("Create a database in an environment."));

const dbGet = Command.make("get", { id: Argument.String("id") }, ({ id }) =>
  runCommand("db get", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const db = yield* client.getDatabase({ id });
      yield* emit(json, "db get", { database: db }, [`${db.name}: ${db.status}`]);
    }),
  ),
).pipe(Command.withDescription("Show a database."));

const dbDelete = Command.make(
  "delete",
  { id: Argument.String("id"), yes: yesFlag },
  ({ id, yes }) =>
    runCommand("db delete", (json) =>
      Effect.gen(function* () {
        yield* confirmDestructive(`delete database ${id}`, yes);
        const client = yield* PanelService;
        yield* client.deleteDatabase({ id });
        yield* emit(json, "db delete", { id }, [`Deleted database ${id}.`]);
      }),
    ),
).pipe(Command.withDescription("Delete a database. Asks for confirmation first."));

export const db = Command.make("db").pipe(
  Command.withDescription("Manage databases."),
  Command.withSubcommands([dbCreate, dbGet, dbDelete, dbTunnel]),
);

// Two steps on purpose: `scalia restore` prepares the restore, `scalia restore confirm` switches to it.
export const restore = Command.make(
  "restore",
  {
    db: Flag.String("db").pipe(Flag.withDescription("Id of the database to restore")),
    at: Flag.String("at").pipe(Flag.withDescription("Point in time, ISO 8601")),
  },
  ({ db, at }) =>
    runCommand("restore", (json) =>
      Effect.gen(function* () {
        const time = yield* requireIsoTime("--at", at);
        const client = yield* PanelService;
        const restore = yield* client.restoreDatabase({ db, at: time });
        yield* emit(json, "restore", { restore }, [
          `Prepared restore ${restore.id} of ${db} to ${time} (${restore.status}).`,
          ...restore.phases.map((phase) => `  - ${phase.name}: ${phase.status}`),
          `Nothing has been switched yet. To switch, run: scalia restore confirm ${restore.id}`,
        ]);
      }),
    ),
).pipe(
  Command.withDescription("Prepare a point-in-time restore. Does not switch the database."),
  Command.withSubcommands([
    Command.make("confirm", { id: Argument.String("id"), yes: yesFlag }, ({ id, yes }) =>
      runCommand("restore confirm", (json) =>
        Effect.gen(function* () {
          yield* confirmDestructive(`switch to restore ${id}`, yes);
          const client = yield* PanelService;
          const restore = yield* client.confirmRestore({ id });
          yield* emit(json, "restore confirm", { restore }, [
            `Switched ${restore.db} to restore ${restore.id} (${restore.status}).`,
          ]);
        }),
      ),
    ).pipe(Command.withDescription("Switch the database to a prepared restore.")),
    Command.make("discard", { id: Argument.String("id"), yes: yesFlag }, ({ id, yes }) =>
      runCommand("restore discard", (json) =>
        Effect.gen(function* () {
          yield* confirmDestructive(`discard restore ${id}`, yes);
          const client = yield* PanelService;
          const restore = yield* client.discardRestore({ id });
          yield* emit(json, "restore discard", { restore }, [
            `Discarded restore ${restore.id}; ${restore.db} keeps running as it was (${restore.status}).`,
          ]);
        }),
      ),
    ).pipe(Command.withDescription("Discard a prepared restore; the database is not switched.")),
  ]),
);
