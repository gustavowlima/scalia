import { expect, test } from "bun:test";
import type { AgentExecutor, CommandResult } from "@/exec/agent-exec";
import { decodeRequest, planOperation, runOperation } from "@/exec/agent-exec";

const INSTANCE = "0d6c3f2e-1b7a-4e8d-9c4f-2a5b6c7d8e9f";

const recordingExecutor = (
  answer: (args: ReadonlyArray<string>) => CommandResult = () => ({ exitCode: 0, output: "" }),
) => {
  const calls: Array<ReadonlyArray<string>> = [];
  const executor: AgentExecutor = {
    run: async (args) => {
      calls.push(args);
      return answer(args);
    },
    writeFile: async () => {},
  };
  return { executor, calls };
};

test("a point-in-time restore is planned as argv arrays, with the target in UTC", () => {
  const plan = planOperation({
    op: "pitr.restore",
    instance: INSTANCE,
    stanza: "main",
    pointInTime: "2026-11-27T22:49:36Z",
  });
  const restore = plan.commands[plan.commands.length - 1] ?? [];
  expect(restore).toContain("pgbackrest");
  expect(restore).toContain("--target=2026-11-27 22:49:36+00");
  expect(restore).toContain("--type=time");
  expect(restore.slice(0, 3)).toEqual(["runuser", "-u", "postgres"]);
});

test("a pitr.start writes a configuration with no TCP listener and a peer-only hba file", () => {
  const plan = planOperation({ op: "pitr.start", instance: INSTANCE, port: 55433 });
  const conf = plan.files.find((file) => file.path.endsWith("postgresql.conf"))?.contents ?? "";
  expect(conf).toContain("port = 55433");
  expect(conf).toContain("listen_addresses = ''");
  expect(conf).toContain("archive_mode = off");
  // Off: the server refuses connections while it replays WAL, so a start that waits for readiness returns after promotion.
  expect(conf).toContain("hot_standby = off");
  const hba = plan.files.find((file) => file.path.endsWith("pg_hba.conf"))?.contents ?? "";
  expect(hba).toContain("local all postgres peer");
  expect(hba).not.toContain("trust");
});

test("a pitr.discard removes only this instance's directories", () => {
  const plan = planOperation({ op: "pitr.discard", instance: INSTANCE });
  expect(plan.commands).toEqual([
    ["rm", "-rf", `/var/lib/scalia/restores/${INSTANCE}`],
    ["rm", "-rf", `/run/scalia/pg-${INSTANCE}`],
  ]);
});

test("the planner refuses a request whose fields could reach a shell or a path", () => {
  const hostile = [
    { op: "pitr.discard", instance: "../../etc" },
    { op: "pitr.discard", instance: `${INSTANCE}; rm -rf /` },
    { op: "pitr.restore", instance: INSTANCE, stanza: "main", pointInTime: "2026-11-27 22:49:36" },
    {
      op: "pitr.restore",
      instance: INSTANCE,
      stanza: "main;reboot",
      pointInTime: "2026-11-27T22:49:36Z",
    },
    { op: "pitr.start", instance: INSTANCE, port: 80 },
    { op: "bridge.apply", name: "eth0", address: "10.0.0.1/24", mtu: 1500 },
    { op: "bridge.apply", name: "scalia-1234abcd", address: "10.0.0.1/24; reboot", mtu: 1500 },
  ];
  for (const request of hostile) {
    const decoded = decodeRequest(JSON.stringify(request));
    expect(decoded.ok).toBe(false);
  }
});

test("a bridge that already exists is the desired state, not a failure", async () => {
  const { executor, calls } = recordingExecutor((args) =>
    args[0] === "ip" && args[1] === "link" && args[2] === "add"
      ? { exitCode: 2, output: "RTNETLINK answers: File exists" }
      : { exitCode: 0, output: "" },
  );
  const result = await runOperation(
    { op: "bridge.apply", name: "scalia-1234abcd", address: "10.200.8.1/27", mtu: 1380 },
    executor,
  );
  expect(result.ok).toBe(true);
  expect(calls.length).toBe(3);
});

test("a bridge command that fails for another reason stops the operation", async () => {
  const { executor, calls } = recordingExecutor((args) =>
    args[2] === "add" ? { exitCode: 1, output: "Permission denied" } : { exitCode: 0, output: "" },
  );
  const result = await runOperation(
    { op: "bridge.apply", name: "scalia-1234abcd", address: "10.200.8.1/27", mtu: 1380 },
    executor,
  );
  expect(result.ok).toBe(false);
  expect(calls.length).toBe(1);
});
