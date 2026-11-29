// The first administrator (T021). `scalia init` creates the one owner of the panel through Better Auth's own user creation:
// the calls the sign-up route makes (password hash, internalAdapter.createUser, the credential account), so no password
// hash is written by hand. The step runs once: it refuses when an owner or admin already exists. The organization it
// creates is the one the panel shows in phase 1 (spec 002-web Assumptions).
//
// Entry: `bun src/cli/first-admin.ts`, run by `scalia init` (apps/cli/src/init/first-admin.ts). The request arrives on stdin
// (FirstAdminRequest), the result leaves on stdout (FirstAdminResult), and a refusal leaves on stderr (FirstAdminRefusal)
// with exit code 1. The database and auth settings come from the environment, as they do for the panel. The password is
// never printed.
import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
  type FirstAdminRefusal,
  FirstAdminRequest,
  type FirstAdminResult,
} from "@scalia/contracts";
import { Console, Effect, Schema, Stdio, Stream } from "effect";
import { type AuthDb, createAuth, makeAuthDb } from "@/auth";
import { PanelDbLive } from "@/db/client";
import { migrationsFolder, pendingMigrations } from "@/db/migrate";

export class AdminRefused extends Schema.TaggedError<AdminRefused>()("AdminRefused", {
  cause: Schema.String,
  fix: Schema.String,
  // The raw error text. It can carry the database URL, so it is printed only in the debug output (SCALIA_DEBUG=1).
  detail: Schema.optional(Schema.String),
}) {}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const RETRY_FIX =
  "Read the cause, fix it, then run scalia init again: this step refuses only when an owner or admin already exists";

// The one Promise boundary of this module: every Better Auth and adapter call goes through it.
const onHost = <A>(call: () => Promise<A>, what: string): Effect.Effect<A, AdminRefused> =>
  Effect.tryPromise({
    try: call,
    catch: (error) =>
      new AdminRefused({
        cause: `${what} failed`,
        fix: RETRY_FIX,
        detail: messageOf(error),
      }),
  });

// The part of the Better Auth instance this step uses. The panel's instance (createAuth) and the in-memory one in the tests
// both have it.
export type AdminAuth = Pick<ReturnType<typeof createAuth>, "$context">;
type AdminContext = Awaited<AdminAuth["$context"]>;

const SLUG = /^[a-z0-9-]{3,40}$/;

// The organization slug: lower-case letters, digits and single dashes, at most 40 characters (the RPC slug rule).
export const slugOf = (name: string): string =>
  name
    .trim()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");

// The advisory lock that serializes first-administrator runs on one install. A run that waits here reads the owner the
// other run wrote, once it holds the lock, and refuses. The lock is session-level and lives on a connection of its own.
// The finalizer closes that connection instead of unlocking it: the session's locks go with it, and a close is not queued
// behind a lock request that is still waiting on the same connection (an unlock would be, and the interrupt would hang).
export const FIRST_ADMIN_LOCK = "scalia.first-admin";

export const withFirstAdminLock = <A, E, R>(
  client: AuthDb["$client"],
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | AdminRefused, R> =>
  Effect.acquireUseRelease(
    onHost(
      () => client.reserve(),
      "reserving a database connection for the first-administrator lock",
    ),
    (connection) =>
      onHost(
        () => connection`select pg_advisory_lock(hashtext(${FIRST_ADMIN_LOCK}))`,
        "taking the first-administrator lock",
      ).pipe(Effect.andThen(self)),
    (connection) =>
      onHost(() => connection.close(), "closing the first-administrator lock connection").pipe(
        Effect.ignore,
      ),
  );

// Compensation for a half-made install: the rows this step created are removed when a later write fails. Best effort,
// because the original failure is the one the operator must read.
const removeUser = (ctx: AdminContext, userId: string) =>
  onHost(() => ctx.internalAdapter.deleteUser(userId), "removing the user").pipe(Effect.ignore);
const removeOrganization = (ctx: AdminContext, organizationId: string) =>
  onHost(
    () =>
      ctx.adapter.delete({
        model: "organization",
        where: [{ field: "id", value: organizationId }],
      }),
    "removing the organization",
  ).pipe(Effect.ignore);

export const createFirstAdmin = Effect.fnUntraced(function* (
  auth: AdminAuth,
  request: FirstAdminRequest,
): Effect.fn.Return<FirstAdminResult, AdminRefused> {
  const slug = slugOf(request.organization);
  if (!SLUG.test(slug))
    return yield* new AdminRefused({
      cause: `the organization name "${request.organization}" gives the slug "${slug}", which needs 3 to 40 letters or digits`,
      fix: "Use an organization name with at least three letters or digits, then run scalia init again",
    });

  const ctx = yield* onHost(() => auth.$context, "starting Better Auth");
  const admins = yield* onHost(
    () =>
      ctx.adapter.findMany({
        model: "member",
        where: [{ field: "role", operator: "in", value: ["owner", "admin"] }],
        limit: 1,
      }),
    "reading the members",
  );
  if (admins.length > 0)
    return yield* new AdminRefused({
      cause: "an owner or admin already exists, so the first administrator was not created",
      fix: "Sign in with that account. The first administrator is created once per install",
    });

  // A user with this email is never reused or removed here. One without an organization is left by an earlier run that
  // stopped between its writes (a crash, which compensation cannot undo): this step cannot prove it created that row, so
  // the operator removes it.
  const sameEmail = yield* onHost(
    () =>
      ctx.adapter.findMany<{ id: string }>({
        model: "user",
        where: [{ field: "email", value: request.email }],
        limit: 1,
      }),
    "reading the users",
  );
  const [existing] = sameEmail;
  if (existing !== undefined) {
    const memberships = yield* onHost(
      () =>
        ctx.adapter.findMany({
          model: "member",
          where: [{ field: "userId", value: existing.id }],
          limit: 1,
        }),
      "reading the memberships",
    );
    return yield* new AdminRefused(
      memberships.length === 0
        ? {
            cause: `a user with the email ${request.email} exists and belongs to no organization, left by an earlier run that stopped part way`,
            fix: `Delete that orphan user from the panel database (delete from "user" where id = '${existing.id}'; its sessions and accounts go with it), then run scalia init again`,
          }
        : {
            cause: `a user with the email ${request.email} already exists`,
            fix: "Use another email for the first administrator, then run scalia init again",
          },
    );
  }

  // The same calls as the sign-up route (api/routes/sign-up.mjs): hash first, then the user, then the credential account.
  const hash = yield* onHost(() => ctx.password.hash(request.password), "hashing the password");
  const user = yield* onHost(
    () =>
      ctx.internalAdapter.createUser(
        { email: request.email, name: request.name, emailVerified: false },
        { method: "email-password" },
      ),
    "creating the user",
  );
  yield* onHost(
    () =>
      ctx.internalAdapter.linkAccount({
        userId: user.id,
        providerId: "credential",
        accountId: user.id,
        password: hash,
      }),
    "saving the credential",
  ).pipe(Effect.onError(() => removeUser(ctx, user.id)));

  const organization = yield* onHost(
    () =>
      ctx.adapter.create({
        model: "organization",
        data: { name: request.organization, slug, createdAt: new Date(), updatedAt: new Date() },
      }),
    "creating the organization",
  ).pipe(Effect.onError(() => removeUser(ctx, user.id)));

  yield* onHost(
    () =>
      ctx.adapter.create({
        model: "member",
        data: {
          organizationId: organization.id,
          userId: user.id,
          role: "owner",
          createdAt: new Date(),
        },
      }),
    "adding the owner",
  ).pipe(
    Effect.onError(() =>
      Effect.all([removeOrganization(ctx, organization.id), removeUser(ctx, user.id)], {
        discard: true,
      }),
    ),
  );

  return { userId: user.id, organizationId: organization.id, organizationSlug: slug };
});

const REQUIRED_SETTINGS: ReadonlyArray<readonly [name: string, fix: string]> = [
  [
    "SCALIA_DB_URL",
    "Set SCALIA_DB_URL to the Postgres URL of the panel database, as for the panel",
  ],
  [
    "BETTER_AUTH_SECRET",
    "Set BETTER_AUTH_SECRET to the same random secret the panel uses (at least 32 characters)",
  ],
  ["BETTER_AUTH_URL", "Set BETTER_AUTH_URL to the public address of the panel"],
];

// The refusal the operator reads: a fixed cause and fix. The raw text stays in AdminRefused.detail and is never printed.
export const refusalOf = (error: unknown): FirstAdminRefusal => {
  if (error instanceof AdminRefused) return { cause: error.cause, fix: error.fix };
  return { cause: "the first administrator step failed without a stated cause", fix: RETRY_FIX };
};

// Reads the request, checks the settings and the schema, then creates the administrator. Settings are read here, at the
// entry, so the core takes an auth instance and stays testable.
export const runFirstAdmin = Effect.gen(function* () {
  const missing = REQUIRED_SETTINGS.filter(([name]) => (process.env[name] ?? "").trim() === "");
  if (missing.length > 0)
    return yield* new AdminRefused({
      cause: `${missing.map(([name]) => `${name} is not set`).join("; ")}`,
      fix: missing[0]?.[1] ?? RETRY_FIX,
    });

  const stdio = yield* Stdio.Stdio;
  const text = yield* Stream.mkString(Stream.decodeText(stdio.stdin)).pipe(
    Effect.mapError(
      (error) =>
        new AdminRefused({
          cause: "the request on stdin cannot be read",
          fix: RETRY_FIX,
          detail: String(error),
        }),
    ),
  );
  const request = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(FirstAdminRequest))(
    text,
  ).pipe(
    Effect.mapError(
      (error) =>
        new AdminRefused({
          cause: "the request on stdin is not a valid first-admin request",
          fix: "Pass the organization, name, email and a password of at least 12 characters, as scalia init does",
          detail: String(error),
        }),
    ),
  );

  const folder = yield* migrationsFolder;
  const pending = yield* pendingMigrations(folder).pipe(
    Effect.mapError((error) => new AdminRefused({ cause: error.cause, fix: error.fix })),
    Effect.provide(PanelDbLive),
  );
  if (pending.length > 0)
    return yield* new AdminRefused({
      cause: `${pending.length} migration(s) are not applied to the panel database, the first is ${pending[0]}`,
      fix: "Run `bun run db:migrate` in apps/api with SCALIA_DB_URL set, then run scalia init again",
    });

  const db = makeAuthDb(process.env.SCALIA_DB_URL ?? "");
  const auth = yield* Effect.try({
    try: () =>
      createAuth({
        db,
        secret: process.env.BETTER_AUTH_SECRET ?? "",
        baseURL: process.env.BETTER_AUTH_URL ?? "",
      }),
    catch: (error) =>
      new AdminRefused({
        cause: "the Better Auth instance cannot be created from the panel settings",
        fix: "Set BETTER_AUTH_SECRET to a random value of at least 32 characters",
        detail: messageOf(error),
      }),
  });
  const result = yield* withFirstAdminLock(db.$client, createFirstAdmin(auth, request)).pipe(
    Effect.ensuring(Effect.promise(() => db.$client.close())),
  );
  yield* Console.log(JSON.stringify(result));
});

if (import.meta.main) {
  BunRuntime.runMain(
    runFirstAdmin.pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          process.stderr.write(`${JSON.stringify(refusalOf(error))}\n`);
          process.exitCode = 1;
        }),
      ),
      Effect.provide(BunServices.layer),
    ),
  );
}
