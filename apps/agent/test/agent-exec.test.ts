import { expect, test } from "bun:test";
import type { AgentExecutor } from "@/exec/agent-exec";
import {
  decodeRequest,
  handleLine,
  MAX_LINE_BYTES,
  planOperation,
  splitFrames,
} from "@/exec/agent-exec";
import { renderReplicaUnit } from "@/exec/quadlet";

// Records every call; no command runs. The argv arrays it records are what the real executor would receive.
const fakeExecutor = (exitCode = 0) => {
  const calls: string[][] = [];
  const files: Array<[string, string]> = [];
  const executor: AgentExecutor = {
    run: async (args) => {
      calls.push([...args]);
      return { exitCode, output: "" };
    },
    writeFile: async (path, contents) => {
      files.push([path, contents]);
    },
  };
  return { executor, calls, files };
};

const digest = `sha256:${"a".repeat(64)}`;
const unit = renderReplicaUnit({
  name: "api-1",
  image: `registry.internal/app@${digest}`,
  ip: "10.96.0.34",
  network: "prod-app",
  memoryMb: 256,
  pidsLimit: 128,
  uid: 10000,
  command: ["sleep", "86400"],
  env: {},
});

test("an operation outside the closed list is refused and the executor is never called", async () => {
  const { executor, calls, files } = fakeExecutor();
  for (const line of [
    '{"op":"run","args":["sh","-c","id"]}',
    '{"op":"exec","cmd":"id"}',
    '{"op":"quadlet.delete","unit":"api-1"}',
  ]) {
    const decoded = decodeRequest(line);
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error.kind).toBe("unknown-operation");
    const response = JSON.parse(await handleLine(line, executor));
    expect(response.ok).toBe(false);
    expect(response.kind).toBe("unknown-operation");
  }
  expect(calls).toEqual([]);
  expect(files).toEqual([]);
});

test("a shell metacharacter in a unit name is refused", () => {
  for (const unitName of ["api;rm -rf /", "api$(id)", "api\nExecStart=/bin/sh", "api 1"]) {
    const decoded = decodeRequest(JSON.stringify({ op: "service.start", unit: unitName }));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(decoded.error.kind).toBe("invalid-operation");
      expect(decoded.error.fix.length).toBeGreaterThan(0);
    }
  }
});

test("a wireguard config without Address or MTU, or without the Interface section, is refused", () => {
  const noAddress = "[Interface]\nListenPort = 51820\nMTU = 1420\n";
  const noMtu = "[Interface]\nAddress = 10.200.0.11/32\nListenPort = 51820\n";
  const notInterface = "[Peer]\nAddress = 10.200.0.11/32\nMTU = 1420\n";
  for (const config of [noAddress, noMtu, notInterface]) {
    expect(decodeRequest(JSON.stringify({ op: "wireguard.apply", config })).ok).toBe(false);
  }
});

test("wireguard apply strips Address and MTU from the file and applies them with ip", () => {
  const config =
    "[Interface]\nAddress = 10.200.0.11/32\nListenPort = 51820\nMTU = 1420\n[Peer]\nPublicKey = x\n";
  const decoded = decodeRequest(JSON.stringify({ op: "wireguard.apply", config }));
  expect(decoded.ok).toBe(true);
  if (decoded.ok) {
    const plan = planOperation(decoded.value);
    const file = plan.files[0]?.contents ?? "";
    expect(file).not.toContain("Address");
    expect(file).not.toContain("MTU");
    expect(plan.commands).toContainEqual([
      "ip",
      "address",
      "replace",
      "10.200.0.11/32",
      "dev",
      "wg0",
    ]);
    expect(plan.commands).toContainEqual(["ip", "link", "set", "dev", "wg0", "mtu", "1420"]);
  }
});

test("a line over 64 KiB is refused by the framing and by the decoder", () => {
  const long = "a".repeat(MAX_LINE_BYTES + 1);
  const framed = splitFrames(`${long}\n`);
  expect(framed.ok).toBe(false);
  if (!framed.ok) expect(framed.error.kind).toBe("line-too-long");
  const decoded = decodeRequest(`{"op":"service.start","unit":"${long}"}`);
  expect(decoded.ok).toBe(false);
  if (!decoded.ok) expect(decoded.error.kind).toBe("line-too-long");
});

test("a line of exactly 64 KiB is accepted by the framing, and an unfinished tail is kept", () => {
  const exact = "a".repeat(MAX_LINE_BYTES);
  const framed = splitFrames(`${exact}\n{"op":`);
  expect(framed.ok).toBe(true);
  if (framed.ok) {
    expect(framed.value.lines).toEqual([exact]);
    expect(framed.value.rest).toBe('{"op":');
  }
});

test("a malformed JSON request is refused with a typed error", () => {
  const decoded = decodeRequest('{"op":"service.start",');
  expect(decoded.ok).toBe(false);
  if (!decoded.ok) {
    expect(decoded.error.kind).toBe("malformed-request");
    expect(decoded.error.cause).toContain("not valid JSON");
  }
  const notObject = decodeRequest("[1,2]");
  expect(notObject.ok).toBe(false);
  if (!notObject.ok) expect(notObject.error.kind).toBe("malformed-request");
});

test("a valid quadlet.apply writes the unit file, then reloads systemd with argv arrays", async () => {
  const { executor, calls, files } = fakeExecutor();
  const line = JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents: unit });
  const response = JSON.parse(await handleLine(line, executor));
  expect(response).toEqual({ ok: true, op: "quadlet.apply" });
  expect(files).toEqual([["/etc/containers/systemd/api-1.container", unit]]);
  expect(calls).toEqual([["systemctl", "daemon-reload"]]);
});

test("service.start and service.stop map to systemctl argv arrays, never a string", async () => {
  const { executor, calls } = fakeExecutor();
  await handleLine('{"op":"service.start","unit":"api-1"}', executor);
  await handleLine('{"op":"service.stop","unit":"api-1"}', executor);
  expect(calls).toEqual([
    ["systemctl", "start", "api-1.service"],
    ["systemctl", "stop", "api-1.service"],
  ]);
});

test("a non-zero exit is refused as an executor error with the command's output", async () => {
  const { executor, calls } = fakeExecutor(1);
  const response = JSON.parse(
    await handleLine(
      JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents: unit }),
      executor,
    ),
  );
  expect(response.ok).toBe(false);
  expect(response.kind).toBe("executor");
  expect(calls).toEqual([["systemctl", "daemon-reload"]]);
});
