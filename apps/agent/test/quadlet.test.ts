import { expect, test } from "bun:test";
import { type ReplicaSpec, renderReplicaUnit } from "@scalia/contracts";
import { Effect } from "effect";
import { handleLine } from "@/exec/agent-exec";
import { QUADLET_DIR } from "@/exec/replicas";
import { fakeHost } from "./support/fake-host";

const digest = `sha256:${"a".repeat(64)}`;
const base = {
  name: "api-1",
  image: `registry.internal/app@${digest}`,
  ip: "10.96.0.34",
  network: "prod-app",
  memoryMb: 256,
  pidsLimit: 256,
  uid: 10000,
  command: ["sleep", "86400"],
  env: { DATABASE_URL: "x" },
};

// The unit the renderer writes for the base spec, with its secrets mount when the test gives one.
const rendered = (extra: Partial<ReplicaSpec> = {}) => renderReplicaUnit({ ...base, ...extra });

// The state of quadlet.apply's host: the unit api-1 is installed with the previous image, and it runs or not, and a drop-in
// directory may exist. Every other command answers 0 with no output.
const UNIT_PATH = `${QUADLET_DIR}/api-1.container`;
const previous = rendered({ image: `registry.internal/app@sha256:${"c".repeat(64)}` });
const applyHost = (running: boolean, dropIn = false) =>
  fakeHost(
    (args) => {
      if (args[1] === "is-active") return { exitCode: 0, output: running ? "active" : "inactive" };
      if (args[1] === "list-units")
        return {
          exitCode: 0,
          output: running ? "api-1.service loaded active running Scalia replica api-1" : "",
        };
      if (args[1] === "show")
        return {
          exitCode: 0,
          output: "Id=api-1.service\nFragmentPath=/run/systemd/generator/api-1.service\n",
        };
      return { exitCode: 0, output: "" };
    },
    { [UNIT_PATH]: previous },
    {},
    {
      [QUADLET_DIR]: ["api-1.container"],
      ...(dropIn ? { "/etc/systemd/system/api-1.service.d": [] } : {}),
    },
  );
test("quadlet.apply refuses to change a unit that runs, and leaves its file unchanged; a stopped unit takes the new file", async () => {
  const next = rendered({ image: `registry.internal/app@sha256:${"a".repeat(64)}` });
  const running = applyHost(true);
  const refused = JSON.parse(
    await Effect.runPromise(
      handleLine(JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents: next })).pipe(
        Effect.provide(running.layer),
      ),
    ),
  );
  expect(refused.ok).toBe(false);
  expect(refused.kind).toBe("executor");
  expect(refused.cause).toMatch(/api-1 runs on this VM/);
  expect(refused.fix).toMatch(/replica\.stop/);
  expect(running.files).toEqual([]);
  expect(running.removed).toEqual([]);
  expect(running.calls.map((args) => args[1])).not.toContain("daemon-reload");

  const stopped = applyHost(false);
  const applied = JSON.parse(
    await Effect.runPromise(
      handleLine(JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents: next })).pipe(
        Effect.provide(stopped.layer),
      ),
    ),
  );
  expect(applied).toEqual({ ok: true, op: "quadlet.apply" });
  expect(stopped.files).toEqual([[UNIT_PATH, next]]);
  expect(stopped.calls.map((args) => args[1])).toContain("daemon-reload");
});

test("a drop-in for the unit refuses quadlet.apply before anything is written or reloaded", async () => {
  const next = rendered();
  const host = applyHost(false, true);
  const refused = JSON.parse(
    await Effect.runPromise(
      handleLine(JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents: next })).pipe(
        Effect.provide(host.layer),
      ),
    ),
  );
  expect(refused.ok).toBe(false);
  expect(refused.cause).toMatch(/drop-ins for api-1\.service/);
  expect(refused.cause).toContain("/etc/systemd/system/api-1.service.d");
  expect(refused.fix).toMatch(/remove those drop-in directories/);
  expect(host.files).toEqual([]);
  expect(host.calls.map((args) => args[1])).not.toContain("daemon-reload");
});
