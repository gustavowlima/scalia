import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpClient, BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { Redactor } from "@/exec/redact";
import { type AgentConfig, type AgentDeps, loadConfig, runAgent } from "@/main";
import { execExecutor } from "@/reconcile/executor";
import { createDesiredStateStore } from "@/reconcile/store";
import { fakeLink } from "./support/fake-link";

// First start (ADR-019): agent-net sends the configured vault.provision once, until agent-exec answers, and keeps the answer.
// The panel link is pointed at a closed port, so runAgent only runs the local steps. The positive cases wait on the fake's
// recorded calls (or on the marker file the answer writes), not on a sleep; the negative cases ("nothing is sent") have no
// signal to wait for, so they run for a fixed short time.

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scalia-vault-first-boot-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const configWith = (vault: AgentConfig["vault"]): AgentConfig => ({
  panelUrl: "https://127.0.0.1:1",
  stateDir: dir,
  execSocket: join(dir, "x.sock"),
  dnsBind: undefined,
  registrationToken: undefined,
  vault,
});

const depsFor = (link: AgentDeps["link"]): AgentDeps => ({
  store: createDesiredStateStore(join(dir, "desired.json")),
  executor: execExecutor(link),
  sealed: { apply: async () => {} },
  link,
});

// Runs the agent until `done` holds, polled every 5 ms, or for at most `cap`. The agent never returns on its own.
const runUntil = (
  config: AgentConfig,
  link: AgentDeps["link"],
  done: () => boolean | Promise<boolean>,
  cap = 10_000,
) => {
  const deadline = Date.now() + cap;
  const waitFor = async () => {
    while (!(await done()) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
  };
  return Effect.runPromise(
    runAgent(config, depsFor(link)).pipe(
      Effect.raceFirst(Effect.promise(waitFor)),
      Effect.timeoutOption(cap),
      Effect.provide(Layer.mergeAll(BunServices.layer, BunHttpClient.layer, Redactor.layer)),
    ),
  );
};

const markerPath = () => join(dir, "vault-provisioned.json");
const markerExists = () =>
  stat(markerPath()).then(
    () => true,
    () => false,
  );

test("the first start sends one vault.provision with the configured option, then keeps the answer", async () => {
  const config = configWith({
    op: "vault.provision",
    option: "file",
    confirm: "root-disk-file-vault",
  });
  const { link, operations } = fakeLink();
  // The marker is written after the answer, so its existence is the signal that the operation was answered.
  await runUntil(config, link, markerExists);
  const provisions = operations.filter((op) => op.op === "vault.provision");
  expect(provisions).toEqual([
    { op: "vault.provision", option: "file", confirm: "root-disk-file-vault" },
  ]);
  expect(JSON.parse(await readFile(markerPath(), "utf8"))).toEqual({ option: "file" });

  // A later start has the marker and sends nothing. Nothing signals that, so the run lasts a fixed short time.
  const again = fakeLink();
  await runUntil(config, again.link, () => false, 600);
  expect(again.operations.some((op) => op.op === "vault.provision")).toBe(false);
});

test("the default option is luks, sent when SCALIA_VAULT is unset", async () => {
  const loaded = loadConfig({}, []);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  expect(loaded.value.vault).toEqual({ op: "vault.provision", option: "luks" });
  const { link, operations } = fakeLink();
  await runUntil(configWith(loaded.value.vault), link, () =>
    operations.some((op) => op.op === "vault.provision"),
  );
  expect(operations).toContainEqual({ op: "vault.provision", option: "luks" });
});

test("a refused provisioning is retried with backoff and never marked done", async () => {
  const config = configWith({ op: "vault.provision", option: "luks" });
  const { link, calls } = fakeLink({
    refuse: {
      "vault.provision": {
        cause: "this VM has no usable TPM (systemd-creds has-tpm2 answered no)",
        fix: "make the TPM usable, or provision with option file and the confirm word",
      },
    },
  });
  // Waits for the second attempt: the first refusal, then the retry after the first backoff step.
  await runUntil(
    config,
    link,
    () => calls.filter((name) => name === "vault.provision").length >= 2,
  );
  expect(calls.filter((name) => name === "vault.provision").length).toBeGreaterThanOrEqual(2);
  expect(await markerExists()).toBe(false);
});

test("a VM the wipe has wiped is not provisioned again by its next start (the marker the wipe writes is done)", async () => {
  // disk.wipe writes this marker (state-disk.ts markWiped) and keeps it; the first boot must read it as done.
  await writeFile(markerPath(), `${JSON.stringify({ option: "wiped" })}\n`);
  const config = configWith({ op: "vault.provision", option: "luks" });
  const { link, operations } = fakeLink();
  await runUntil(config, link, () => false, 600);
  expect(operations.some((op) => op.op === "vault.provision")).toBe(false);
  expect(JSON.parse(await readFile(markerPath(), "utf8"))).toEqual({ option: "wiped" });
});

test("the SCALIA_VAULT choice is read from the environment, and file without its confirm word is refused with the fix", () => {
  const file = loadConfig(
    { SCALIA_VAULT: "file", SCALIA_VAULT_CONFIRM: "root-disk-file-vault" },
    [],
  );
  expect(file.ok && file.value.vault).toEqual({
    op: "vault.provision",
    option: "file",
    confirm: "root-disk-file-vault",
  });
  expect(loadConfig({ SCALIA_VAULT: "tpm2" }, []).ok).toBe(true);
  // none is the choice of a VM with no vault: it is sent as is, and needs no confirm word.
  const none = loadConfig({ SCALIA_VAULT: "none" }, []);
  expect(none.ok && none.value.vault).toEqual({ op: "vault.provision", option: "none" });

  const noConfirm = loadConfig({ SCALIA_VAULT: "file" }, []);
  expect(noConfirm.ok).toBe(false);
  if (!noConfirm.ok) {
    expect(noConfirm.error.cause).toContain("confirm word");
    expect(noConfirm.error.fix).toContain("SCALIA_VAULT_CONFIRM=root-disk-file-vault");
  }
  const wrongWord = loadConfig({ SCALIA_VAULT: "file", SCALIA_VAULT_CONFIRM: "yes" }, []);
  expect(wrongWord.ok).toBe(false);
  const unknown = loadConfig({ SCALIA_VAULT: "passphrase" }, []);
  expect(unknown.ok).toBe(false);
  if (!unknown.ok) expect(unknown.error.fix).toContain("luks");
});
