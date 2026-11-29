// Boot recovery when agent-exec's socket is not listening yet: agent-exec is Type=simple, so agent-net can reach the
// socket a few milliseconds after agent-exec logs that it serves. A socket that refuses a few times and then serves must
// still start the saved replica; a socket that never serves must end boot with a report that names the path and the fix,
// and agent-net must keep running.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpClient, BunServices } from "@effect/platform-bun";
import { Effect, Layer, Option, Schedule } from "effect";
import { Redactor } from "@/exec/redact";
import { type AgentConfig, type AgentDeps, runAgent } from "@/main";
import { makeExecLink, retryingLink } from "@/net/exec-link";
import { bootRecovery, sealedSecretsOver } from "@/reconcile/boot";
import { execExecutor } from "@/reconcile/executor";
import { createDesiredStateStore, type DesiredStateStore } from "@/reconcile/store";
import { fakeLink } from "./support/fake-link";

let dir = "";
let store: DesiredStateStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scalia-boot-socket-"));
  store = createDesiredStateStore(join(dir, "desired.json"));
  await store.save({ version: 2, replicas: [{ id: "web-2", image: "app:2" }] });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

// The schedule is the value under test: three retries, no waiting. Production uses EXEC_SOCKET_RETRY.
const THREE_RETRIES = Schedule.recurs(3);

test("a socket that refuses twice and then serves: boot still starts the saved replica", async () => {
  const { link, calls, operations } = fakeLink({ replicas: [], unreachable: 2 });
  const retrying = retryingLink(link, THREE_RETRIES);
  const result = await bootRecovery(store, execExecutor(retrying), sealedSecretsOver(retrying), 0);
  // The secrets step is the first call: two refusals, then the answer.
  expect(calls.filter((name) => name === "secrets.restore")).toHaveLength(3);
  expect(operations).toEqual([{ op: "service.start", unit: "web-2" }]);
  expect(result).toEqual({
    ok: true,
    value: {
      kind: "applied",
      version: 2,
      steps: [
        { name: "sealed-secrets", status: "applied" },
        { name: "start web-2@app:2", status: "applied" },
      ],
    },
  });
});

test("a socket that never serves: one attempt and three retries per call, then boot reports the step that could not reach it", async () => {
  const { link, calls, operations } = fakeLink({
    replicas: [],
    unreachable: Number.POSITIVE_INFINITY,
  });
  const retrying = retryingLink(link, THREE_RETRIES);
  const result = await bootRecovery(store, execExecutor(retrying), sealedSecretsOver(retrying), 0);
  expect(calls.filter((name) => name === "secrets.restore")).toHaveLength(4);
  expect(calls.filter((name) => name === "replicas.list")).toHaveLength(4);
  expect(operations).toEqual([]);
  // Boot completes: the report is returned, not thrown, and the failed steps carry the cause and the fix.
  expect(result.ok).toBe(true);
  if (result.ok && result.value.kind === "applied") {
    const [secrets, list] = result.value.steps;
    expect(secrets).toMatchObject({ name: "sealed-secrets", status: "failed" });
    expect(list).toMatchObject({ name: "list-running", status: "failed" });
    expect(list?.cause).toContain("did not carry replicas.list");
    expect(list?.fix).toContain("scalia-agent-exec.service");
  } else {
    throw new Error("expected an applied report");
  }
});

test("a real socket path that never exists is reported with the path and the fix, and agent-net keeps running", async () => {
  const socket = join(dir, "missing.sock");
  const link = retryingLink(makeExecLink(socket), THREE_RETRIES);
  const deps: AgentDeps = {
    store,
    executor: execExecutor(link),
    sealed: sealedSecretsOver(link),
    link,
  };

  const result = await bootRecovery(store, deps.executor, deps.sealed, 0);
  if (result.ok && result.value.kind === "applied") {
    const [secrets, list] = result.value.steps;
    expect(secrets?.status).toBe("failed");
    expect(secrets?.cause).toContain(socket);
    expect(list?.status).toBe("failed");
    expect(list?.cause).toContain(socket);
    expect(list?.fix).toContain("SCALIA_EXEC_SOCKET");
  } else {
    throw new Error("expected an applied report");
  }

  // The whole process: boot's failure is logged and the panel link keeps trying, so runAgent does not return.
  const config: AgentConfig = {
    panelUrl: "https://127.0.0.1:1",
    stateDir: dir,
    execSocket: socket,
    dnsBind: undefined,
    registrationToken: undefined,
    vault: { op: "vault.provision", option: "luks" },
  };
  const layers = Layer.mergeAll(BunServices.layer, BunHttpClient.layer, Redactor.layer);
  const outcome = await Effect.runPromise(
    runAgent(config, deps).pipe(Effect.timeoutOption("1 second"), Effect.provide(layers)),
  );
  expect(Option.isNone(outcome)).toBe(true);
}, 20000);
