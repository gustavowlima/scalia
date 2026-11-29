import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { organization } from "better-auth/plugins";
import { Effect, Fiber, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { type AuthDb, createAuth, makeAuthDb } from "@/auth";
import {
  type AdminAuth,
  createFirstAdmin,
  FIRST_ADMIN_LOCK,
  refusalOf,
  slugOf,
  withFirstAdminLock,
} from "@/cli/first-admin";

const SECRET = "x".repeat(40);
const BASE_URL = "http://127.0.0.1:8080";
const PASSWORD = "correct-horse-battery";

const request = (email: string) => ({
  organization: "Acme Labs",
  name: "Ana",
  email,
  password: PASSWORD,
});

// The in-memory Better Auth instance: the same user creation and password hashing as the panel, with no database.
// The cast is the test's invariant: betterAuth() with a memory adapter exposes the $context the step reads, and the
// options it is built with do not change those calls.
const memoryAuth = () =>
  betterAuth({
    secret: SECRET,
    baseURL: BASE_URL,
    database: memoryAdapter({
      user: [],
      account: [],
      session: [],
      verification: [],
      organization: [],
      member: [],
    }),
    emailAndPassword: { enabled: true },
    // The organization plugin adds the organization and member models the step writes.
    plugins: [organization()],
  }) as unknown as AdminAuth & ReturnType<typeof betterAuth>;

test("the organization name becomes a slug the RPC accepts", () => {
  expect(slugOf("Acme Labs")).toBe("acme-labs");
  expect(slugOf("  Ação & Co. 2026 ")).toBe("acao-co-2026");
  expect(slugOf("!!")).toBe("");
});

test("the first administrator is an owner who can sign in with the password", async () => {
  const auth = memoryAuth();
  const result = await Effect.runPromise(createFirstAdmin(auth, request("ana@example.com")));
  expect(result.organizationSlug).toBe("acme-labs");

  const signedIn = await auth.api.signInEmail({
    body: { email: "ana@example.com", password: PASSWORD },
  });
  expect(signedIn.user.id).toBe(result.userId);

  const ctx = await auth.$context;
  const members = await ctx.adapter.findMany<{ role: string; userId: string }>({
    model: "member",
  });
  expect(members).toEqual([expect.objectContaining({ role: "owner", userId: result.userId })]);
});

test("a second run refuses when an owner already exists, and creates nothing", async () => {
  const auth = memoryAuth();
  await Effect.runPromise(createFirstAdmin(auth, request("ana@example.com")));
  const refusal = await Effect.runPromise(
    Effect.flip(createFirstAdmin(auth, request("bruno@example.com"))),
  );
  expect(refusal.cause).toContain("already exists");
  expect(refusal.fix).toContain("Sign in");

  const ctx = await auth.$context;
  const users = await ctx.adapter.findMany<{ email: string }>({ model: "user" });
  expect(users.map((user) => user.email)).toEqual(["ana@example.com"]);
});

test("an organization name without three letters or digits is refused before anything is written", async () => {
  const auth = memoryAuth();
  const refusal = await Effect.runPromise(
    Effect.flip(createFirstAdmin(auth, { ...request("ana@example.com"), organization: "!!" })),
  );
  expect(refusal.cause).toContain("needs 3 to 40 letters or digits");
  const ctx = await auth.$context;
  expect(await ctx.adapter.findMany({ model: "user" })).toEqual([]);
});

test("a user with the same email and no organization is refused, with the row to remove", async () => {
  const auth = memoryAuth();
  const ctx = await auth.$context;
  // The same call the step makes for the owner (method "email-password"), so the row is an ordinary user.
  const orphan = await ctx.internalAdapter.createUser(
    { email: "ana@example.com", name: "Ana", emailVerified: false },
    { method: "email-password" },
  );
  const refusal = await Effect.runPromise(
    Effect.flip(createFirstAdmin(auth, request("ana@example.com"))),
  );
  expect(refusal.cause).toContain("belongs to no organization");
  expect(refusal.fix).toContain(`where id = '${orphan.id}'`);
  expect(await ctx.adapter.findMany({ model: "organization" })).toEqual([]);
});

test("a database URL in a step's error is not in the printed refusal, and the raw text stays in detail", async () => {
  const auth = memoryAuth();
  const ctx = await auth.$context;
  const url = "postgresql://scalia:not-a-real-secret@db.internal:5432/scalia";
  const create = ctx.adapter.create;
  ctx.adapter.create = (async (input: Parameters<typeof create>[0]) => {
    if (input.model === "member") throw new Error(`could not connect to ${url}`);
    return create(input);
  }) as typeof create;
  const refusal = await Effect.runPromise(
    Effect.flip(createFirstAdmin(auth, request("ana@example.com"))),
  );
  const printed = JSON.stringify(refusalOf(refusal));
  expect(printed).not.toContain(url);
  expect(printed).not.toContain("not-a-real-secret");
  expect(refusal.detail).toContain(url);
});

test("a failure while adding the owner removes the user and the organization the step created", async () => {
  const auth = memoryAuth();
  const ctx = await auth.$context;
  // The wrapper fails only the membership insert and forwards every other call unchanged. The cast is the test's
  // invariant: the wrapped function keeps the adapter's signature.
  const create = ctx.adapter.create;
  ctx.adapter.create = (async (input: Parameters<typeof create>[0]) => {
    if (input.model === "member") throw new Error("disk full");
    return create(input);
  }) as typeof create;
  const refusal = await Effect.runPromise(
    Effect.flip(createFirstAdmin(auth, request("ana@example.com"))),
  );
  // The cause names the step; the raw "disk full" text stays in detail, out of the refusal line.
  expect(refusal.cause).toBe("adding the owner failed");
  expect(refusal.cause).not.toContain("disk full");
  expect(refusal.detail).toContain("disk full");
  expect(await ctx.adapter.findMany({ model: "user" })).toEqual([]);
  expect(await ctx.adapter.findMany({ model: "organization" })).toEqual([]);
});

// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

// Resolves with the promise's value, or with "timed out" after ms, so a hang fails the test instead of stalling the run.
const within = <A>(ms: number, promise: Promise<A>) =>
  new Promise<A | "timed out">((resolve, reject) => {
    const timer = setTimeout(() => resolve("timed out"), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

// One run of the step, under the same lock the entry point takes. The outcome is data, so a race can be read back.
const attemptRun = (db: AuthDb, auth: AdminAuth, name: string, mail: string) =>
  Effect.runPromise(
    withFirstAdminLock(
      db.$client,
      createFirstAdmin(auth, { ...request(mail), organization: name }),
    ).pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    ),
  );

// Whether the first-administrator lock is free, read from a session of its own. A successful try-lock is released at once.
const lockIsFree = async (db: AuthDb): Promise<boolean> => {
  const session = await db.$client.reserve();
  try {
    const rows = await session`select pg_try_advisory_lock(hashtext(${FIRST_ADMIN_LOCK})) as got`;
    const got = rows[0]?.got === true;
    if (got) await session`select pg_advisory_unlock(hashtext(${FIRST_ADMIN_LOCK}))`;
    return got;
  } finally {
    session.release();
  }
};

// Applies the panel's migrations to a scratch database with the repo's runner (apps/api/src/db/migrate.ts), as
// `bun run db:migrate` does. The URL goes in the environment, never on argv. Fails with the runner's output.
const migrateScratch = async (scratchUrl: string): Promise<void> => {
  const run = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const handle = yield* spawner.spawn(
          ChildProcess.make(process.execPath, [`${import.meta.dir}/../src/db/migrate.ts`], {
            cwd: `${import.meta.dir}/..`,
            extendEnv: true,
            env: { SCALIA_DB_URL: scratchUrl },
          }),
        );
        const [exitCode, stderr] = yield* Effect.all(
          [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stderr))],
          { concurrency: "unbounded" },
        );
        return { exitCode: Number(exitCode), stderr };
      }),
    ).pipe(Effect.provide(BunServices.layer)),
  );
  if (run.exitCode !== 0)
    throw new Error(`the migrations did not apply to the scratch database: ${run.stderr.trim()}`);
};

describe.skipIf(!hasDb)("first administrator on the panel database", () => {
  let db: ReturnType<typeof makeAuthDb>;
  let auth: ReturnType<typeof createAuth>;
  // The rows the runs of this file created, removed afterwards. Rows that were already in the database are never touched.
  const created: { userIds: string[]; organizationIds: string[] } = {
    userIds: [],
    organizationIds: [],
  };
  const email = () => `${crypto.randomUUID()}@example.test`;
  const organization = () => `Test ${crypto.randomUUID().slice(0, 8)}`;

  beforeAll(() => {
    db = makeAuthDb(url);
    auth = createAuth({ db, secret: SECRET, baseURL: BASE_URL });
  });

  afterAll(async () => {
    for (const id of created.organizationIds)
      await db.$client`delete from organization where id = ${id}`;
    for (const id of created.userIds) await db.$client`delete from "user" where id = ${id}`;
    await db.$client.close();
  });

  // One run of the step, and the rows it created are remembered for the cleanup above.
  const attempt = async (name: string, mail: string) => {
    const result = await attemptRun(db, auth, name, mail);
    if (result.ok) {
      created.userIds.push(result.value.userId);
      created.organizationIds.push(result.value.organizationId);
    }
    return result;
  };

  // The owners and admins in the database, across all organizations. The step refuses when this is not zero, so a
  // database with earlier owners (scalia_test has some) exercises the refusal path, and an empty one the creation path.
  const ownerCount = async (): Promise<number> => {
    const rows =
      await db.$client`select count(*)::int as n from member where role in ('owner', 'admin')`;
    return rows[0]?.n ?? 0;
  };

  test("the step creates the owner once, and a second run refuses", async () => {
    if ((await ownerCount()) > 0) {
      const refusal = await attempt(organization(), email());
      expect(refusal.ok).toBe(false);
      if (!refusal.ok) expect(refusal.error.cause).toContain("already exists");
      return;
    }
    const first = await attempt(organization(), email());
    if (!first.ok) throw new Error("the first run was refused on an empty install");
    const rows = await db.$client`select role from member where user_id = ${first.value.userId}`;
    expect(rows.map((row: { role: string }) => row.role)).toEqual(["owner"]);
    const second = await attempt(organization(), email());
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.cause).toContain("already exists");
  });

  test("two runs racing for the first administrator leave one owner, and the loser is refused", async () => {
    const ownersBefore = await ownerCount();
    const name = organization();
    const results = await Promise.all([attempt(name, email()), attempt(name, email())]);
    const winners = results.filter((result) => result.ok);
    const losers = results.filter((result) => !result.ok);
    if (ownersBefore === 0) {
      expect(winners).toHaveLength(1);
      expect(await ownerCount()).toBe(1);
    } else {
      // An install with an owner creates nothing: both runs are refused and the owner count does not move.
      expect(winners).toHaveLength(0);
      expect(await ownerCount()).toBe(ownersBefore);
    }
    expect(losers.length).toBeGreaterThan(0);
    for (const loser of losers) {
      if (loser.ok) throw new Error("expected a refused run");
      expect(loser.error.cause).toContain("already exists");
      expect(loser.error.fix).toContain("Sign in");
    }
  });

  test("the lock is free again when a run ends, even when the run refuses", async () => {
    await attempt(organization(), email());
    const rows =
      await db.$client`select pg_try_advisory_lock(hashtext(${FIRST_ADMIN_LOCK})) as got`;
    expect(rows[0]?.got).toBe(true);
    await db.$client`select pg_advisory_unlock(hashtext(${FIRST_ADMIN_LOCK}))`;
  });

  // Blocked: Postgres lists an advisory lock that is not granted.
  const waitUntilBlocked = async () => {
    for (let tries = 0; tries < 100; tries += 1) {
      const rows =
        await db.$client`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`;
      if ((rows[0]?.n ?? 0) > 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  };

  test("a run blocks on the lock another run holds before it looks for an owner", async () => {
    // The holder stands for a run in progress: it holds the lock on its own connection.
    const holder = await db.$client.reserve();
    try {
      await holder`select pg_advisory_lock(hashtext(${FIRST_ADMIN_LOCK}))`;
      const waiting = attempt(organization(), email());
      // A run that looked for an owner first would have refused at once, with no lock request at all.
      const blocked = await waitUntilBlocked();
      expect(blocked).toBe(true);
      await holder`select pg_advisory_unlock(hashtext(${FIRST_ADMIN_LOCK}))`;
      const result = await waiting;
      if (result.ok) {
        // Only on an install without an owner: the waiting run was the first and wrote the one owner.
        expect(await ownerCount()).toBe(1);
      } else {
        expect(result.error.cause).toContain("already exists");
      }
    } finally {
      await holder`select pg_advisory_unlock(hashtext(${FIRST_ADMIN_LOCK}))`.catch(() => undefined);
      holder.release();
    }
  });

  test("an interrupted run that waits on the lock finishes at once, and the lock is free for the next run", async () => {
    // The holder is another session that keeps the lock, so the run below waits on it.
    const holder = await db.$client.reserve();
    try {
      await holder`select pg_advisory_lock(hashtext(${FIRST_ADMIN_LOCK}))`;
      const fiber = Effect.runFork(withFirstAdminLock(db.$client, Effect.void));
      expect(await waitUntilBlocked()).toBe(true);
      // Interrupting must not wait for the holder: the finalizer closes the run's connection and the wait ends with it.
      const interrupted = await within(5000, Effect.runPromise(Fiber.interrupt(fiber)));
      expect(interrupted).not.toBe("timed out");
      await holder`select pg_advisory_unlock(hashtext(${FIRST_ADMIN_LOCK}))`;
      const next = await within(
        5000,
        Effect.runPromise(withFirstAdminLock(db.$client, Effect.succeed("ran"))),
      );
      expect(next).toBe("ran");
    } finally {
      await holder`select pg_advisory_unlock(hashtext(${FIRST_ADMIN_LOCK}))`.catch(() => undefined);
      holder.release();
    }
  });
});

// The creation path needs an install with no owner, and scalia_test never is one. These tests run on a scratch database
// that this file creates with the same role, migrates with the repo's runner and drops when the file ends, passing or not.
// Its name ends in _test, and no other database is touched.
describe.skipIf(!hasDb)("first administrator on an empty scratch database", () => {
  const scratchName = `scalia_first_admin_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}_test`;
  let admin: AuthDb;
  let db: AuthDb;
  let auth: ReturnType<typeof createAuth>;
  const email = () => `${crypto.randomUUID()}@example.test`;
  const organization = () => `Race ${crypto.randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    // The same server and role as SCALIA_DB_URL, with the scratch name as the database. Read here, not at describe time,
    // because a run without a database still loads this file.
    const scratch = new URL(url);
    scratch.pathname = `/${scratchName}`;
    admin = makeAuthDb(url);
    await admin.$client.unsafe(`create database "${scratchName}"`);
    await migrateScratch(scratch.toString());
    db = makeAuthDb(scratch.toString());
    auth = createAuth({ db, secret: SECRET, baseURL: BASE_URL });
  }, 60_000);

  afterAll(async () => {
    try {
      await db?.$client.close();
      await admin?.$client.unsafe(`drop database if exists "${scratchName}" with (force)`);
    } finally {
      await admin?.$client.close();
    }
  });

  const ownerCount = async (): Promise<number> => {
    const rows =
      await db.$client`select count(*)::int as n from member where role in ('owner', 'admin')`;
    return rows[0]?.n ?? 0;
  };

  test("on an empty install two concurrent runs create one owner, and the run that loses is refused with cause and fix", async () => {
    expect(await ownerCount()).toBe(0);
    const name = organization();
    const results = await Promise.all([
      attemptRun(db, auth, name, email()),
      attemptRun(db, auth, name, email()),
    ]);
    const winners = results.filter((result) => result.ok);
    const losers = results.filter((result) => !result.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(await ownerCount()).toBe(1);
    const users = await db.$client`select count(*)::int as n from "user"`;
    expect(users[0]?.n).toBe(1);
    const organizations = await db.$client`select count(*)::int as n from organization`;
    expect(organizations[0]?.n).toBe(1);
    const [loser] = losers;
    if (!loser || loser.ok) throw new Error("expected one refused run");
    expect(loser.error.cause).toContain("already exists");
    expect(loser.error.fix).toContain("Sign in");
  });

  test("the lock is held while a run is in progress, and free again after it", async () => {
    let heldDuringRun = false;
    await Effect.runPromise(
      withFirstAdminLock(
        db.$client,
        Effect.promise(async () => {
          heldDuringRun = !(await lockIsFree(db));
        }),
      ),
    );
    expect(heldDuringRun).toBe(true);
    expect(await lockIsFree(db)).toBe(true);
  });
});
