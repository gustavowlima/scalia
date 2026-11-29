import { PanelRpc } from "@scalia/contracts";
import { Effect, type Exit, Layer, ManagedRuntime } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { initLogger } from "evlog";
import { createAuditDrain, createInMemoryChainState } from "@/audit/pipeline";
import type { Principal } from "@/rpc/ports";
import { createInMemoryStore, type Store } from "@/rpc/store";
import { auditSinkFor, makeServerLayer } from "@/server";

// Shared harness for the 002-web acceptance tests: same shape as rpc-wiring.test.ts.
export const PANEL_ORIGIN = "http://panel.test";

const principals: Record<string, Principal> = {
  "tok-owner": { userId: "usr_owner", recentMfaAt: null },
  "tok-viewer": { userId: "usr_viewer", recentMfaAt: null },
  "tok-other": { userId: "usr_other", recentMfaAt: null },
};
export const authenticator = { authenticate: async (token: string) => principals[token] ?? null };

// usr_owner owns org_acme; usr_viewer reads it; usr_other owns org_other only.
export const seededStore = async (): Promise<Store> => {
  const store = createInMemoryStore();
  const member = (id: string, userId: string, scopeId: string, role: "owner" | "viewer") =>
    store.members.put({ id, userId, scopeType: "org", scopeId, role });
  await member("mem_owner", "usr_owner", "org_acme", "owner");
  await member("mem_viewer", "usr_viewer", "org_acme", "viewer");
  await member("mem_other", "usr_other", "org_other", "owner");
  await store.projects.put({ id: "prj_web", orgId: "org_acme", name: "Web", slug: "web" });
  await store.environments.put({
    id: "env_prod",
    projectId: "prj_web",
    name: "production",
    kind: "standard",
  });
  // Preview: database.create needs no backup destination there.
  await store.environments.put({
    id: "env_preview",
    projectId: "prj_web",
    name: "pr-1",
    kind: "preview",
  });
  return store;
};

// Extra server options the 002-web work adds (panel origin); cast so this file typechecks before they exist.
export const serve = async (store: Store, extra: Record<string, unknown> = {}) => {
  // The entrypoint installs the audit drain (index.ts, batched). The harness uses the same chain drain unbatched, so a
  // record is in the store before the next call reads it.
  initLogger({ drain: createAuditDrain(auditSinkFor(store), createInMemoryChainState()) });
  const options = { store, authenticator, publicUrl: PANEL_ORIGIN, ...extra } as Parameters<
    typeof makeServerLayer
  >[1];
  const runtime = ManagedRuntime.make(makeServerLayer(0, options));
  const server = await runtime.runPromise(HttpServer.HttpServer);
  if (server.address._tag === "UnixPathAddress") throw new Error("test server must use TCP");
  const base = `http://127.0.0.1:${server.address.port}`;
  return { base, url: `${base}/rpc`, dispose: () => runtime.dispose() };
};

// Calls a procedure by tag (it may not exist in the contract yet) as the holder of `token`.
export const callAs = (
  url: string,
  token: string,
  tag: string,
  payload: unknown,
  headers: Record<string, string> = {},
): Promise<Exit.Exit<unknown, unknown>> => {
  const protocol = RpcClient.layerProtocolHttp({
    url,
    transformClient: (client) =>
      HttpClient.mapRequest(client, (req) =>
        HttpClientRequest.setHeaders(HttpClientRequest.bearerToken(req, token), headers),
      ),
  }).pipe(Layer.provide(Layer.mergeAll(RpcSerialization.layerJson, FetchHttpClient.layer)));
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* RpcClient.make(PanelRpc, { flatten: true });
        const call = client as unknown as (
          t: string,
          i: unknown,
        ) => Effect.Effect<unknown, unknown>;
        return yield* Effect.exit(Effect.suspend(() => call(tag, payload)));
      }).pipe(Effect.provide(protocol)),
    ),
  );
};

export const failureTag = (exit: Exit.Exit<unknown, unknown>): string | undefined =>
  exit._tag === "Failure"
    ? ((
        exit.cause.reasons.find((r) => r._tag === "Fail") as
          | { error?: { _tag?: string } }
          | undefined
      )?.error?._tag ?? "Defect")
    : undefined;
