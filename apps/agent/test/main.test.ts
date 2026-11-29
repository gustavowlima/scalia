// The agent-net process: its config (refused when a value cannot work) and its boot, registration and link, against a
// fake panel that requires the VM's client certificate (mTLS) and an agent-exec behind a real socket.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpClient, BunHttpServer, BunServices } from "@effect/platform-bun";
import { AGENT_SYNC_PATH, AgentRpc, type SyncEvent } from "@scalia/contracts";
import { Effect, Layer, Stream } from "effect";
import { HttpRouter } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { Redactor } from "@/exec/redact";
import { type AgentConfig, type AgentDeps, loadConfig, runAgent } from "@/main";
import type { SealedSecrets } from "@/reconcile/boot";
import { execExecutor } from "@/reconcile/executor";
import { createDesiredStateStore } from "@/reconcile/store";
import { withExecServer } from "./support/exec-server";
import { makePki, type Pki } from "./support/pki";

// ---- config ----

test("the config defaults are local: a bare start never reaches a remote panel", () => {
  const config = loadConfig({}, []);
  expect(config.ok).toBe(true);
  if (config.ok) {
    expect(config.value.panelUrl).toBe("https://127.0.0.1:8443");
    expect(config.value.stateDir).toBe("/var/lib/scalia/state");
    expect(config.value.execSocket).toBe("/run/scalia/agent-exec.sock");
    expect(config.value.dnsBind).toBeUndefined();
    expect(config.value.registrationToken).toBeUndefined();
  }
});

test("flags win over the environment, and the token comes from the environment only", () => {
  const config = loadConfig(
    { SCALIA_PANEL_URL: "https://env.example", SCALIA_REGISTRATION_TOKEN: "tok" },
    ["--panel-url=https://flag.example", "--dns-bind=10.96.0.1:53"],
  );
  expect(config.ok).toBe(true);
  if (config.ok) {
    expect(config.value.panelUrl).toBe("https://flag.example");
    expect(config.value.registrationToken).toBe("tok");
    expect(config.value.dnsBind).toEqual({ address: "10.96.0.1", port: 53 });
  }
  const bad = loadConfig({}, ["--token=secret"]);
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error.fix).toContain("--panel-url");
});

test("a config value that cannot work is refused with a cause and a fix", () => {
  for (const [env, argv, cause] of [
    [{ SCALIA_PANEL_URL: "not a url" }, [], "is not a URL"],
    [{ SCALIA_PANEL_URL: "ftp://panel" }, [], "must use https"],
    [{ SCALIA_PANEL_URL: "http://panel:8443" }, [], "must use https (it uses http:)"],
    [{ SCALIA_PANEL_URL: "ws://panel:8443" }, [], "must use https (it uses ws:)"],
    [{ SCALIA_STATE_DIR: "relative/state" }, [], "is not an absolute path"],
    [{ SCALIA_DNS_BIND: "gateway:53" }, [], "is not IPv4 address:port"],
  ] as const) {
    const result = loadConfig(env, [...argv]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.cause).toContain(cause);
      expect(result.error.fix.length).toBeGreaterThan(0);
    }
  }
});

// ---- smoke: boot, registration state, then the mTLS link, against a fake panel and a real agent-exec socket ----

let dir = "";
let port = 0;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scalia-main-"));
  port = 34000 + Math.floor(Math.random() * 20000);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const AWS_KEY = "AKIAABCDEFGHIJKLMNOP";
const OP_ID = "0f8fad5b-d9cb-469f-a165-8c45a5c3b9b1";
const EVENTS: ReadonlyArray<SyncEvent> = [
  { seq: 1, event: { kind: "desired", version: 2, replicas: [{ id: "web-1", image: "app:1" }] } },
  {
    seq: 2,
    event: {
      kind: "operation",
      operationId: OP_ID,
      operation: { op: "service.start", unit: "web-1" },
    },
  },
];

// The fake panel: serves the events from the requested number and records what the agent does: the order of the sync
// requests, the acknowledgements and the operation results. It serves wss with TLS, and it requires the VM's client
// certificate, signed by the test CA, so a link without a certificate never completes its handshake.
const fakePanel = (order: string[], pki: Pki) => {
  const results: Array<{ operationId: string; ok: boolean; cause?: string }> = [];
  const handlers = AgentRpc.toLayer({
    "agent.sync": ({ fromSeq }) => {
      order.push("panel:sync");
      return Stream.fromIterable(EVENTS.filter((event) => event.seq >= fromSeq));
    },
    "agent.ack": () => Effect.void,
    "agent.result": ({ operationId, ok, cause }) =>
      Effect.sync(() => {
        results.push({ operationId, ok, ...(cause === undefined ? {} : { cause }) });
      }),
    "agent.renew": () => Effect.die("not used in this test"),
  });
  const server = HttpRouter.serve(
    RpcServer.layerHttp({ group: AgentRpc, path: AGENT_SYNC_PATH }).pipe(
      Layer.provide(handlers),
      Layer.provide(RpcSerialization.layerJson),
    ),
    { disableLogger: true },
  ).pipe(
    Layer.provideMerge(
      BunHttpServer.layer({
        port,
        hostname: "127.0.0.1",
        tls: {
          cert: pki.panelCertPem,
          key: pki.panelKeyPem,
          ca: pki.caPem,
          requestCert: true,
          rejectUnauthorized: true,
        },
      }),
    ),
  );
  return { server, results };
};

test("boot runs first, the link presents the VM's certificate, and a refused operation reaches the panel redacted", async () => {
  const pki = await makePki(dir);
  const order: string[] = [];
  const panel = fakePanel(order, pki);
  const stateDir = join(dir, "state");
  // A saved state exists, so boot has something to apply; the identity exists, so registration is not attempted.
  const store = createDesiredStateStore(join(stateDir, "desired.json"));
  await store.save({ version: 1, replicas: [] });
  await mkdir(stateDir, { recursive: true });
  await writeFile(
    join(stateDir, "identity.json"),
    JSON.stringify({ vmId: "vm-test", certificatePem: pki.vmCertPem, panelVersion: "0.0.0" }),
  );
  // The VM's identity key, sealed on the VM as agent-exec keeps it (identity-key, the pair's JSON form).
  const vault = {
    "identity-key": JSON.stringify({ pkcs8: pki.vmKeyPkcs8Base64, spki: "", raw: "" }),
  };

  // The first start succeeds, so the desired state converges; the operation's start is refused with a secret in the output.
  let starts = 0;
  const answer = () => {
    starts += 1;
    return starts === 1
      ? { exitCode: 0, output: "" }
      : { exitCode: 1, output: `unit failed with key ${AWS_KEY}` };
  };
  const sealed: SealedSecrets = {
    apply: async () => {
      order.push("boot:secrets");
    },
  };
  const config: AgentConfig = {
    panelUrl: `https://127.0.0.1:${port}`,
    stateDir,
    execSocket: join(dir, "x.sock"),
    dnsBind: undefined,
    registrationToken: undefined,
    vault: { op: "vault.provision", option: "luks" },
  };

  await withExecServer({ answer, vault }, async ({ link, calls }) => {
    const deps: AgentDeps = {
      store,
      executor: execExecutor(link),
      sealed,
      link,
      panelCa: pki.caPem,
    };
    const layers = Layer.mergeAll(BunServices.layer, BunHttpClient.layer, Redactor.layer);
    await Effect.runPromise(
      Effect.scoped(
        Layer.launch(panel.server).pipe(
          Effect.forkScoped,
          Effect.andThen(
            runAgent(config, deps).pipe(Effect.timeoutOption("4 seconds"), Effect.provide(layers)),
          ),
        ),
      ),
    );

    // Boot first: the saved state's secrets step runs before the link asks the panel for anything.
    expect(order.indexOf("boot:secrets")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("boot:secrets")).toBeLessThan(order.indexOf("panel:sync"));
    // The desired state converged through agent-exec: the replica started, as a systemctl argv.
    expect(calls).toContainEqual(["systemctl", "start", "web-1.service"]);
    // The refused operation came back to the panel with its secret redacted by agent-exec.
    expect(panel.results.length).toBe(1);
    const [result] = panel.results;
    expect(result?.operationId).toBe(OP_ID);
    expect(result?.ok).toBe(false);
    expect(result?.cause).toContain("[REDACTED]");
    expect(result?.cause ?? "").not.toContain(AWS_KEY);
  });
}, 20000);

// Bug (assessed 2026-11-28, sc004 run): the agent had no way to trust a panel whose certificate a private CA signed: the panel
// CA was a test-only dependency that the entry never set. SCALIA_PANEL_CA_FILE names the CA's PEM file; unset trusts the system.
test("SCALIA_PANEL_CA_FILE names the panel's CA file, and is unset by default", () => {
  const withCa = loadConfig(
    { SCALIA_PANEL_URL: "https://panel.example", SCALIA_PANEL_CA_FILE: "/etc/scalia/panel-ca.pem" },
    [],
  );
  expect(withCa.ok).toBe(true);
  if (withCa.ok) expect(withCa.value.panelCaFile).toBe("/etc/scalia/panel-ca.pem");
  const bare = loadConfig({}, []);
  if (bare.ok) expect(bare.value.panelCaFile).toBeUndefined();
});
