// Seeds the e2e account on scalia_test: one user with a confirmed TOTP second factor, one organization where that user
// is owner, one project with a production environment and a service. Run before the e2e suite:
//   SCALIA_DB_URL=postgresql://…/scalia_test BETTER_AUTH_SECRET=… BETTER_AUTH_URL=… E2E_FIXTURE=<file> bun test/support/e2e-seed.ts
// The fixture (a password and a TOTP secret for this test account only) is written to E2E_FIXTURE in the OS temp dir,
// never to the repository, and is never printed.
import { createAuth, makeAuthDb } from "@/auth";
import { createPostgresStore } from "@/rpc/pg-store";

const url = process.env.SCALIA_DB_URL ?? "";
const fixturePath = process.env.E2E_FIXTURE ?? "";
if (!url.endsWith("_test"))
  throw new Error("SCALIA_DB_URL must point at a database whose name ends in _test");
if (
  fixturePath === "" ||
  (!fixturePath.startsWith("/tmp") && !fixturePath.includes("/var/folders/"))
) {
  throw new Error("E2E_FIXTURE must be a file in the OS temp directory");
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
// RFC 6238 code for the current time, the same algorithm as the authenticator app. Duplicated from the web e2e helper
// (apps/web/test/e2e/support/totp.ts) because a test entry must not import across packages.
const totpNow = async (secret: string): Promise<string> => {
  let value = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const ch of secret.replace(/=+$/u, "").toUpperCase()) {
    value = ((value << 5) | BASE32.indexOf(ch)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const counter = Math.floor(Date.now() / 1000 / 30);
  const message = new ArrayBuffer(8);
  const view = new DataView(message);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const key = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(bytes),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((mac[offset] ?? 0) & 0x7f) << 24) |
    ((mac[offset + 1] ?? 0) << 16) |
    ((mac[offset + 2] ?? 0) << 8) |
    (mac[offset + 3] ?? 0);
  return String(binary % 1_000_000).padStart(6, "0");
};

const db = makeAuthDb(url);
const auth = createAuth({
  db,
  secret: process.env.BETTER_AUTH_SECRET ?? "",
  baseURL: process.env.BETTER_AUTH_URL ?? "",
});
const store = createPostgresStore();

const suffix = crypto.randomUUID().slice(0, 8);
const email = `e2e-${suffix}@example.test`;
const password = `e2e-${crypto.randomUUID()}`;

const signed = await auth.api.signUpEmail({
  body: { email, password, name: "E2E Deployer" },
  returnHeaders: true,
});
const headers = new Headers({
  cookie: (signed.headers.get("set-cookie") ?? "").split(";")[0] ?? "",
});

const org = await auth.api.createOrganization({
  headers,
  body: { name: `E2E ${suffix}`, slug: `e2e-${suffix}` },
});
const orgId = org.id;
// createOrganization already wrote the owner membership (the Better Auth "member" table is the org store).

const projectId = crypto.randomUUID();
await store.projects.put({ id: projectId, orgId, name: "Demo", slug: `demo-${suffix}` });
const envId = crypto.randomUUID();
await store.environments.put({ id: envId, projectId, name: "production", kind: "standard" });
const serviceId = crypto.randomUUID();
await store.services.put({
  id: serviceId,
  scope: { scopeType: "project", scopeId: projectId },
  envId,
  name: "web",
  port: 8080,
  replicas: 1,
  exposed: false,
  healthCheck: { path: "/health", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
  resourceClass: "default",
});

// A server that has registered and reported, so the Servers list and the server detail have data (S15, S16). No agent runs in e2e:
// the row is what an agent registering would leave.
const vmId = crypto.randomUUID();
await store.vms.put({
  id: vmId,
  orgId,
  name: "worker-1",
  roles: ["worker"],
  state: "ready",
  lastSeenAt: new Date().toISOString(),
  versions: { agent: "0.1.0", edge: null, docker: null },
  capacity: { cpus: 4, memoryMb: 8192, diskMb: 102400 },
  address: "10.200.0.2",
  bootedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
});

// Enable the second factor. The secret comes from the TOTP URI; the first code confirms it.
const enabled = await auth.api.enableTwoFactor({ headers, body: { password } });
// The plugin answers "otp" (email code) or "totp"; only "totp" carries the secret for an authenticator app.
if (enabled.method !== "totp") throw new Error("the second factor was not offered as TOTP");
const totpSecret = new URL(enabled.totpURI).searchParams.get("secret") ?? "";
if (totpSecret === "") throw new Error("the TOTP URI carries no secret");
await auth.api.verifyTOTP({ headers, body: { code: await totpNow(totpSecret) } });

await Bun.write(
  fixturePath,
  JSON.stringify({
    email,
    password,
    totpSecret,
    orgId,
    projectSlug: `demo-${suffix}`,
    serviceId,
    vmId,
    envName: "production",
  }),
);
await db.$client.close();
process.stdout.write("e2e fixture written\n");
// The store pool would keep the process alive.
process.exit(0);
