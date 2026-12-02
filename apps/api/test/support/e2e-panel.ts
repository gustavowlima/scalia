// The panel for the e2e run: the same server builder as index.ts, the built web app served by the panel, and a replica
// driver that succeeds. Production never runs this file. The VM driver lives in apps/agent and is not wired yet, so the
// deploy path here proves the UI and the operation engine, not a real VM.
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { installAuditDrain } from "@/audit/pipeline";
import { createAuth, makeAuthDb, panelAuthenticator } from "@/auth";
import { generateKey } from "@/crypto/envelope";
import type { ReplicaDriver } from "@/deploy/driver";
import { createPostgresStore } from "@/rpc/pg-store";
import { auditSinkFor, makeServerLayer } from "@/server";

const url = process.env.SCALIA_DB_URL ?? "";
if (!url.endsWith("_test"))
  throw new Error("SCALIA_DB_URL must point at a database whose name ends in _test");
const publicUrl = process.env.BETTER_AUTH_URL ?? "";
const port = Number(process.env.SCALIA_API_PORT ?? "8090");
const webDist = process.env.SCALIA_WEB_DIST ?? "";

const succeeds = async () => ({ ok: true as const });
// The digest of all "f" stands for an image whose replicas never pass their health check: the deploy rolls back, so
// the failed-deploy screens (FR-059) can be reached in the browser. Every other digest goes live.
const FAILING_DIGEST = `sha256:${"f".repeat(64)}`;
const failingDigests = new Set<string>();
const simulatedReplicas: ReplicaDriver = {
  scaleNew: async (serviceId, imageDigest) => {
    if (imageDigest === FAILING_DIGEST) failingDigests.add(serviceId);
    else failingDigests.delete(serviceId);
    return { ok: true as const };
  },
  awaitHealth: async (serviceId) =>
    failingDigests.has(serviceId)
      ? {
          ok: false as const,
          cause: "The new replicas did not answer their health check within 60 s.",
          fix: "Read the release's logs, fix the image and deploy again.",
        }
      : { ok: true as const },
  shiftTraffic: succeeds,
  rollback: succeeds,
};

// Secrets and storage in the browser: one data key for every scope, and an in-memory bucket with Object Lock on, so
// a storage connection, a database's backups and secrets can be made in the e2e run. No S3 is reached.
const key = generateKey();
const objects = new Map<string, string>();
const simulatedStorage = () => ({
  put: async (objectKey: string, body: string) => {
    objects.set(objectKey, body);
  },
  get: async (objectKey: string) => {
    const body = objects.get(objectKey);
    if (body === undefined) throw new Error("NoSuchKey");
    return body;
  },
  list: async (prefix: string) => [...objects.keys()].filter((k) => k.startsWith(prefix)),
  remove: async (objectKey: string) => {
    objects.delete(objectKey);
  },
  objectLockEnabled: async () => true,
});

const db = makeAuthDb(url);
const auth = createAuth({ db, secret: process.env.BETTER_AUTH_SECRET ?? "", baseURL: publicUrl });
const store = createPostgresStore();
// As in the production boot (index.ts): audit records reach the database, so the Activity screen has events to show.
installAuditDrain(auditSinkFor(store), await store.auditChain.heads());

const server = makeServerLayer(port, {
  store,
  auth,
  publicUrl,
  webDist: webDist === "" ? undefined : webDist,
  hostname: "127.0.0.1",
  authenticator: panelAuthenticator(store, auth),
  replicas: simulatedReplicas,
  keys: { dataKey: async () => ({ ok: true as const, key }) },
  storage: simulatedStorage,
});

BunRuntime.runMain(Layer.launch(server).pipe(Effect.provide(BunServices.layer)));
