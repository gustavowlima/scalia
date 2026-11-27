import { expect, test } from "bun:test";
import { Effect, Exit } from "effect";
import { Headers } from "effect/http";
import { mockAudit } from "evlog";
import type { ProcedureTag } from "@/authz/procedures";
import { generateKey } from "@/crypto/envelope";
import { buildHandlers, defaultPorts } from "@/rpc/handlers";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore, type Store } from "@/rpc/store";

const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: new Date() },
  "tok-viewer": { userId: "usr_viewer", recentMfaAt: new Date() },
  "tok-reader": { userId: "usr_reader", recentMfaAt: new Date() },
  "tok-reader-stale": {
    userId: "usr_reader",
    recentMfaAt: new Date(Date.now() - 20 * 60_000),
  },
};
const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

const seed = async (): Promise<Store> => {
  const store = createInMemoryStore();
  await store.members.put({
    id: "mem_owner",
    userId: "usr_owner",
    scopeType: "org",
    scopeId: "org_acme",
    role: "owner",
  });
  await store.members.put({
    id: "mem_viewer",
    userId: "usr_viewer",
    scopeType: "org",
    scopeId: "org_acme",
    role: "viewer",
  });
  await store.members.put({
    id: "mem_reader",
    userId: "usr_reader",
    scopeType: "org",
    scopeId: "org_acme",
    role: "secret-reader",
  });
  return store;
};

type AnyHandler = (payload: unknown, options: unknown) => Effect.Effect<unknown, unknown>;
const callAs = (
  handlers: ReturnType<typeof buildHandlers>,
  token: string,
  tag: ProcedureTag,
  payload: unknown,
) =>
  Effect.runPromiseExit(
    (handlers[tag] as unknown as AnyHandler)(payload, {
      headers: Headers.fromInput({ authorization: `Bearer ${token}` }),
    }),
  );

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit)
    ? (exit.cause.reasons.find((reason) => reason._tag === "Fail")?.error as
        | { readonly _tag?: string; readonly cause?: string; readonly fix?: string }
        | undefined)
    : undefined;

const key = generateKey();
const withKey = {
  ...defaultPorts,
  authenticator,
  keys: { dataKey: async () => ({ ok: true as const, key }) },
};

test("a viewer calling secret.set gets Forbidden and the denial is recorded", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  const captured = mockAudit();
  try {
    const exit = await callAs(handlers, "tok-viewer", "secret.set", {
      scopeType: "org",
      scopeId: "org_acme",
      name: "DATABASE_URL",
      value: "postgres://u:p@h/db",
    });
    expect(failureOf(exit)?._tag).toBe("Forbidden");
    captured.assertAudit({ action: "secret.set", outcome: "denied" });
  } finally {
    captured.restore();
  }
});

test("a secret-reader reveals inside the MFA window, and the trail records the name only", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  const value = "postgres://u:s3cret-value@db.internal/app";
  const captured = mockAudit();
  try {
    const set = await callAs(handlers, "tok-owner", "secret.set", {
      scopeType: "org",
      scopeId: "org_acme",
      name: "DATABASE_URL",
      value,
    });
    expect(Exit.isSuccess(set)).toBe(true);
    const reveal = await callAs(handlers, "tok-reader", "secret.reveal", {
      scopeType: "org",
      scopeId: "org_acme",
      name: "DATABASE_URL",
    });
    expect(Exit.isSuccess(reveal) ? (reveal.value as { value: string }).value : undefined).toBe(
      value,
    );
    captured.assertAudit({ action: "secret.reveal", outcome: "success" });
    expect(JSON.stringify(captured.events)).not.toContain("s3cret-value");
  } finally {
    captured.restore();
  }
});

test("a reveal with two-factor older than 15 minutes is refused with RecentMfaRequired", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  const captured = mockAudit();
  try {
    await callAs(handlers, "tok-owner", "secret.set", {
      scopeType: "org",
      scopeId: "org_acme",
      name: "API_KEY",
      value: "abc",
    });
    const exit = await callAs(handlers, "tok-reader-stale", "secret.reveal", {
      scopeType: "org",
      scopeId: "org_acme",
      name: "API_KEY",
    });
    expect(failureOf(exit)?._tag).toBe("RecentMfaRequired");
    captured.assertAudit({ action: "secret.reveal", outcome: "denied" });
  } finally {
    captured.restore();
  }
});

test("secret.set without a configured data key is refused and names the missing key", async () => {
  const handlers = buildHandlers(await seed(), { ...defaultPorts, authenticator });
  const exit = await callAs(handlers, "tok-owner", "secret.set", {
    scopeType: "org",
    scopeId: "org_acme",
    name: "API_KEY",
    value: "abc",
  });
  expect(failureOf(exit)?._tag).toBe("Conflict");
  expect(failureOf(exit)?.cause).toContain("no data key is configured");
});

test("a deleted secret is hidden from secret.list", async () => {
  const handlers = buildHandlers(await seed(), withKey);
  await callAs(handlers, "tok-owner", "secret.set", {
    scopeType: "org",
    scopeId: "org_acme",
    name: "TOKEN",
    value: "x",
  });
  await callAs(handlers, "tok-owner", "secret.delete", {
    scopeType: "org",
    scopeId: "org_acme",
    name: "TOKEN",
  });
  const listed = await callAs(handlers, "tok-viewer", "secret.list", {
    scopeType: "org",
    scopeId: "org_acme",
  });
  expect(Exit.isSuccess(listed) ? listed.value : undefined).toEqual([]);
});
