// The agent-net boundary (ADR-007): the unprivileged process never produces a privileged argv. Two checks: the source of
// the net side imports no module that runs a command, and the net side's work (boot, desired state, operations) runs over
// the link, with a host that records any command it would run. That host must record none.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { addressSetStore } from "@/net/dns";
import { makeSyncHandlers } from "@/net/handlers";
import { bootRecovery, sealedSecretsOver } from "@/reconcile/boot";
import { execExecutor } from "@/reconcile/executor";
import { createDesiredStateStore } from "@/reconcile/store";
import { fakeHost } from "./support/fake-host";
import { fakeLink } from "./support/fake-link";

const SRC = join(import.meta.dir, "..", "src");

// The modules agent-net is made of: the net and reconcile folders and the process entry.
const NET_FILES = (() => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".ts")) files.push(path);
    }
  };
  walk(join(SRC, "net"));
  walk(join(SRC, "reconcile"));
  files.push(join(SRC, "main.ts"));
  return files;
})();

test("the agent-net sources import no privileged module (the redactor from exec/ is the only one)", () => {
  const offenders: string[] = [];
  for (const file of NET_FILES) {
    for (const match of readFileSync(file, "utf8").matchAll(/from "(@\/exec\/[^"]+)"/g)) {
      if (match[1] !== "@/exec/redact") offenders.push(`${file}: ${match[1]}`);
    }
  }
  expect(offenders).toEqual([]);
});

test("the agent-net work runs over the link and the host records no command", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scalia-boundary-"));
  try {
    const host = fakeHost();
    const link = fakeLink({ replicas: [] });
    const store = createDesiredStateStore(join(dir, "desired.json"));
    const executor = execExecutor(link.link);
    await store.save({ version: 1, replicas: [{ id: "web-1", image: "app:1" }] });

    const boot = await bootRecovery(store, executor, sealedSecretsOver(link.link), 0);
    expect(boot.ok).toBe(true);

    // The net side declares no host requirement. The fake host is provided anyway, so a command it ran would be recorded.
    const handlers = await Effect.runPromise(
      makeSyncHandlers({
        store,
        executor,
        link: link.link,
        addressSets: addressSetStore(),
        say: () => Effect.void,
      }).pipe(Effect.provide(host.layer)),
    );
    await Effect.runPromise(
      handlers.desired({ version: 2, replicas: [{ id: "web-2", image: "app:2" }] }),
    );
    const outcome = await Effect.runPromise(
      handlers.operation({ op: "service.start", unit: "web-2" }),
    );
    expect(outcome.ok).toBe(true);

    // Every step went to the link as a typed request. The host, which would have run any command, saw none.
    expect(link.calls).toContain("replicas.list");
    expect(link.calls).toContain("secrets.restore");
    expect(link.calls).toContain("service.start web-2");
    expect(host.calls).toEqual([]);
    expect(host.files).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
