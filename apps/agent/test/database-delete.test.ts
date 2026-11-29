import { expect, test } from "bun:test";
import { Effect } from "effect";
import { asResult, runOperation } from "@/exec/agent-exec";
import { fakeHost } from "./support/fake-host";

// spec database-delete (FR-002, FR-005): db.delete removes the instance from the VM: the unit stops, its Quadlet file, data
// volume, pgBackRest directory, secret directory and entry in the sealed secrets index go. The storage is never touched.
const INSTANCE = "11111111-2222-4333-8444-555555555555";
const UNIT = `scalia-db-${INSTANCE}`;
const op = { op: "db.delete", instance: INSTANCE, confirm: "delete-database" } as const;
const index = JSON.stringify({
  [UNIT]: { uid: 999, secrets: [{ name: "POSTGRES_PASSWORD", version: 1, value: "x".repeat(32) }] },
  "web-1": { uid: 10000, secrets: [{ name: "API_KEY", version: 1, value: "y".repeat(32) }] },
});

test("db.delete stops the instance and removes its unit, volume, files and secrets, and keeps other units' secrets", async () => {
  const host = fakeHost(undefined, {}, { secrets: index });
  const result = await Effect.runPromise(
    asResult(runOperation(op)).pipe(Effect.provide(host.layer)),
  );
  expect(result.ok).toBe(true);
  expect(host.calls).toEqual([
    ["systemctl", "stop", `${UNIT}.service`],
    ["systemctl", "daemon-reload"],
    ["podman", "volume", "exists", UNIT],
    ["podman", "volume", "rm", UNIT],
  ]);
  expect(host.removed).toEqual(
    expect.arrayContaining([
      `/etc/containers/systemd/${UNIT}.container`,
      `/var/lib/scalia-exec/databases/${INSTANCE}`,
      `/run/scalia/secrets/${UNIT}`,
    ]),
  );
  expect(Object.keys(JSON.parse(host.vault.get("secrets") ?? "{}"))).toEqual(["web-1"]);
  // No pgBackRest command: the backups in the storage stay (FR-005).
  expect(host.calls.flat()).not.toContain("pgbackrest");
});

test("db.delete again, with nothing of the instance left, answers ok", async () => {
  const host = fakeHost((args) =>
    args[0] === "systemctl" && args[1] === "stop"
      ? { exitCode: 5, output: `Failed to stop ${UNIT}.service: Unit ${UNIT}.service not loaded.` }
      : args[0] === "podman" && args[2] === "exists"
        ? { exitCode: 1, output: "" }
        : { exitCode: 0, output: "" },
  );
  const result = await Effect.runPromise(
    asResult(runOperation(op)).pipe(Effect.provide(host.layer)),
  );
  expect(result.ok).toBe(true);
  expect(host.calls.some((args) => args[2] === "rm")).toBe(false);
});

test("db.delete refuses an operation without the literal confirmation", async () => {
  const host = fakeHost();
  const { handleLine } = await import("@/exec/agent-exec");
  const reply = JSON.parse(
    await Effect.runPromise(
      handleLine(JSON.stringify({ op: "db.delete", instance: INSTANCE })).pipe(
        Effect.provide(host.layer),
      ),
    ),
  );
  expect(reply.ok).toBe(false);
  expect(host.calls).toEqual([]);
});
