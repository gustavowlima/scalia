import { expect, test } from "bun:test";
import { Forbidden } from "@scalia/contracts";
import { Effect, Exit, Logger, ManagedRuntime } from "effect";
import { HttpServer } from "effect/http";
import { guardDefects, UNEXPECTED_CAUSE, UNEXPECTED_FIX } from "@/rpc/defects";
import { createInMemoryStore, type Store } from "@/rpc/store";
import { makeServerLayer } from "@/server";

// A fake database error: the SQL, the host and the key fragment must never reach a response.
const SQL_FRAGMENT = "SELECT password_hash FROM users WHERE api_key = 'sk_live_4f9c2a77e1'";
const HOST_FRAGMENT = "db-primary.internal:5432";

const principals: Record<string, { userId: string; recentMfaAt: null }> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
};
const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

// A store whose project listing dies with a database error that carries the fragments above.
const storeWhoseListDies = async (): Promise<Store> => {
  const store = createInMemoryStore();
  await store.members.put({
    id: "mem_owner",
    userId: "usr_owner",
    scopeType: "org",
    scopeId: "org_acme",
    role: "owner",
  });
  return {
    ...store,
    projects: {
      ...store.projects,
      list: async () => {
        throw new Error(`${SQL_FRAGMENT} on ${HOST_FRAGMENT}`);
      },
    },
  };
};

// The defect of an exit, or undefined when the exit did not die.
const dieOf = (exit: Exit.Exit<unknown, unknown>): unknown => {
  if (!Exit.isFailure(exit)) return undefined;
  return exit.cause.reasons.find((reason) => reason._tag === "Die")?.defect;
};

test("an RPC call whose handler dies with a database error returns a fixed defect, not the raw text", async () => {
  const runtime = ManagedRuntime.make(
    makeServerLayer(0, { store: await storeWhoseListDies(), authenticator }),
  );
  const server = await runtime.runPromise(HttpServer.HttpServer);
  if (server.address._tag === "UnixPathAddress")
    throw new Error("The test server must listen on TCP.");
  try {
    const response = await fetch(`http://127.0.0.1:${server.address.port}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer tok-owner" },
      body: JSON.stringify([
        {
          _tag: "Request",
          id: "1",
          tag: "project.list",
          payload: { orgId: "org_acme" },
          headers: [],
        },
      ]),
    });
    const text = await response.text();
    expect(text).not.toContain(SQL_FRAGMENT);
    expect(text).not.toContain("sk_live_4f9c2a77e1");
    expect(text).not.toContain(HOST_FRAGMENT);
    expect(text).toContain(UNEXPECTED_CAUSE);
    expect(text).toContain(UNEXPECTED_FIX);
  } finally {
    await runtime.dispose();
  }
});

test("a defect of a procedure is logged with Effect.logError, and the log keeps the raw text", async () => {
  const logged: Array<string> = [];
  const capture = Logger.make<unknown, void>(({ logLevel, message }) => {
    if (logLevel === "Error")
      logged.push(Array.isArray(message) ? message.map(String).join(" ") : String(message));
  });
  const guarded = guardDefects({ "project.list": () => Effect.die(new Error(SQL_FRAGMENT)) });
  const exit = await Effect.runPromiseExit(
    guarded["project.list"]().pipe(Effect.provide(Logger.layer([capture]))),
  );
  expect(logged.join("\n")).toContain("panel procedure project.list died");
  expect(logged.join("\n")).toContain(SQL_FRAGMENT);
  expect(dieOf(exit)).toEqual({ name: "Error", cause: UNEXPECTED_CAUSE, fix: UNEXPECTED_FIX });
});

test("a typed refusal passes through the guard unchanged, with its own cause and fix", async () => {
  const refusal = new Forbidden({
    cause: "the caller is not a member of this organization",
    fix: "ask an owner to add you",
  });
  const guarded = guardDefects({ "project.create": () => Effect.fail(refusal) });
  const exit = await Effect.runPromiseExit(guarded["project.create"]());
  expect(Exit.isFailure(exit)).toBe(true);
  const failure = Exit.isFailure(exit)
    ? exit.cause.reasons.find((reason) => reason._tag === "Fail")?.error
    : undefined;
  expect(failure).toBe(refusal);
  expect(dieOf(exit)).toBeUndefined();
});

// specs/web-closing FR-008: the screen shows "cause fix", so both are full sentences.
test("the fixed defect text is two full sentences @web-closing @FR-008", () => {
  for (const text of [UNEXPECTED_CAUSE, UNEXPECTED_FIX]) expect(text).toMatch(/^[A-Z].*\.$/);
});
