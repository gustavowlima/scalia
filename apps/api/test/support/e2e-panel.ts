// The panel for the e2e run: the same server builder as index.ts, the built web app served by the panel, and a replica
// driver that succeeds. Production never runs this file. The VM driver lives in apps/agent and is not wired yet, so the
// deploy path here proves the UI and the operation engine, not a real VM.
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { createAuth, makeAuthDb, panelAuthenticator } from "@/auth";
import type { ReplicaDriver } from "@/deploy/driver";
import { createPostgresStore } from "@/rpc/pg-store";
import { makeServerLayer } from "@/server";

const url = process.env.SCALIA_DB_URL ?? "";
if (!url.endsWith("_test"))
  throw new Error("SCALIA_DB_URL must point at a database whose name ends in _test");
const publicUrl = process.env.BETTER_AUTH_URL ?? "";
const port = Number(process.env.SCALIA_API_PORT ?? "8090");
const webDist = process.env.SCALIA_WEB_DIST ?? "";

const succeeds = async () => ({ ok: true as const });
const simulatedReplicas: ReplicaDriver = {
  scaleNew: succeeds,
  awaitHealth: succeeds,
  shiftTraffic: succeeds,
  rollback: succeeds,
};

const db = makeAuthDb(url);
const auth = createAuth({ db, secret: process.env.BETTER_AUTH_SECRET ?? "", baseURL: publicUrl });
const store = createPostgresStore();

const server = makeServerLayer(port, {
  store,
  auth,
  publicUrl,
  webDist: webDist === "" ? undefined : webDist,
  hostname: "127.0.0.1",
  authenticator: panelAuthenticator(store, auth),
  replicas: simulatedReplicas,
});

BunRuntime.runMain(Layer.launch(server).pipe(Effect.provide(BunServices.layer)));
