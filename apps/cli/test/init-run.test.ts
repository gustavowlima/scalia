import { expect, test } from "bun:test";
import { planInit } from "@/init/plan";
import { type InitPorts, type KeyBytes, runInit } from "@/init/run";
import { combineKek, splitKek } from "@/init/shamir";

const plan = planInit({
  organization: "Acme",
  adminEmail: "ana@example.com",
  rootCaCommonName: "Scalia Root CA",
  shareHolders: ["Ana", "Bruno", "Carla"],
  threshold: 2,
  kekFile: "/var/lib/scalia/kek",
  rootCaDir: "/media/offline",
  agentCaCert: "/etc/scalia/agent-ca.pem",
  agentCaKey: "/etc/scalia/agent-ca.key",
});
const CA_FILES = ["/media/offline/root-ca.key", "/etc/scalia/agent-ca.key"];
const KEK = new Uint8Array(32).fill(7) as KeyBytes;

// A typed failure as the adapters raise it: a cause and a fix (PlatError has the same two fields).
const typedFailure = (cause: string, fix: string) =>
  Object.assign(new Error(cause), { cause, fix });

// Fakes for the adapters. Every call is written to one log, so the order the steps ran in can be read back.
const fakes = (
  options: {
    readonly adminFails?: Error;
    readonly writeFails?: Error;
    readonly printFails?: Error;
  } = {},
) => {
  const log: string[] = [];
  const removed: string[] = [];
  const printed: Array<{ holder: string; share: Uint8Array }> = [];
  const written: Array<{ path: string; kek: KeyBytes }> = [];
  let generated = 0;
  const ports: InitPorts = {
    splitKek,
    createAgentCa: async () => {
      log.push("ca");
      return CA_FILES;
    },
    createFirstAdmin: async () => {
      log.push("admin");
      if (options.adminFails !== undefined) throw options.adminFails;
    },
    writeKekFile: async (kek, path) => {
      log.push("write");
      if (options.writeFails !== undefined) throw options.writeFails;
      written.push({ path, kek });
    },
    removeFile: async (path) => {
      log.push("remove");
      removed.push(path);
      const index = written.findIndex((entry) => entry.path === path);
      if (index !== -1) written.splice(index, 1);
    },
    printShare: (holder, share) => {
      log.push(`print:${holder}`);
      if (options.printFails !== undefined) throw options.printFails;
      printed.push({ holder, share });
    },
  };
  const newKey = (): KeyBytes => {
    generated += 1;
    return KEK;
  };
  return { ports, log, printed, written, removed, newKey, generated: () => generated };
};

test("a full run creates the admin, writes the KEK file, then prints one share per holder in order", async () => {
  const { ports, log, printed, written, newKey } = fakes();
  const outcome = await runInit(plan, ports, newKey);
  expect(outcome).toMatchObject({ ok: true, sharesPrinted: 3 });
  if (!outcome.ok) throw new Error("expected a run");
  // Before T021 created the CA in the run, the outcome listed the two offline root CA steps for the operator.
  expect(outcome.caFiles).toEqual(CA_FILES);
  expect(log).toEqual(["ca", "write", "admin", "print:Ana", "print:Bruno", "print:Carla"]);
  expect(written.map((entry) => entry.path)).toEqual(["/var/lib/scalia/kek"]);
  // The file holds the KEK that was generated, and any two printed shares rebuild it.
  expect(Array.from(written[0]?.kek ?? [])).toEqual(Array.from(KEK));
  const [first, , third] = printed;
  if (first === undefined || third === undefined) throw new Error("expected three printed shares");
  const rebuilt = await combineKek([first.share, third.share]);
  expect(Array.from(rebuilt)).toEqual(Array.from(KEK));
});

test("a failed admin step removes the KEK file this run wrote, and no share is printed", async () => {
  const { ports, log, printed, written, removed, newKey, generated } = fakes({
    adminFails: typedFailure(
      "the database refused the user",
      "Run the migrations, then run scalia init again",
    ),
  });
  const outcome = await runInit(plan, ports, newKey);
  expect(outcome).toEqual({
    ok: false,
    cause: "the database refused the user",
    fix: "Run the migrations, then run scalia init again",
  });
  expect(generated()).toBe(1);
  // Old order (before the KEK file moved ahead of the admin): ["admin"], with no KEK file written at all.
  // Before the CA step: ["write", "admin", "remove"]. The CA files go with the KEK file.
  expect(log).toEqual(["ca", "write", "admin", "remove", "remove", "remove"]);
  expect(removed).toEqual([...CA_FILES, "/var/lib/scalia/kek"]);
  expect(written).toEqual([]);
  expect(printed).toEqual([]);
});

test("a failed KEK file write stops the run before any share is printed", async () => {
  const { ports, log, printed, newKey } = fakes({
    writeFails: typedFailure(
      "a KEK file already exists at /var/lib/scalia/kek",
      "Keep the existing file",
    ),
  });
  const outcome = await runInit(plan, ports, newKey);
  expect(outcome).toMatchObject({
    ok: false,
    cause: "a KEK file already exists at /var/lib/scalia/kek",
  });
  // Old order: ["admin", "write"]. The KEK file is now written first, so a refused write stops the run before the admin.
  expect(log).toEqual(["ca", "write", "remove", "remove"]);
  expect(printed).toEqual([]);
});

test("a step error without a fix keeps its message and gets the generic fix", async () => {
  const { ports, newKey } = fakes({ adminFails: new Error("boom") });
  const outcome = await runInit(plan, ports, newKey);
  expect(outcome).toEqual({
    ok: false,
    cause: "boom",
    fix: "Read the cause above, then run init on a fresh install",
  });
});

test("a failure after the admin exists keeps the CA and KEK files: rows are already encrypted with that KEK", async () => {
  const { ports, removed, newKey } = fakes({ printFails: new Error("printer gone") });
  const outcome = await runInit(plan, ports, newKey);
  expect(outcome).toMatchObject({ ok: false, cause: "printer gone" });
  expect(removed).toEqual([]);
});
