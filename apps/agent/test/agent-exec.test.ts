import { expect, test } from "bun:test";
import { renderReplicaUnit } from "@scalia/contracts";
import { Effect } from "effect";
import {
  decodeRequest,
  handleLine,
  MAX_LINE_BYTES,
  runOperation,
  splitFrames,
} from "@/exec/agent-exec";
import { QUADLET_DIR } from "@/exec/replicas";
import { planWireguard } from "@/exec/wireguard";
import { fakeHost } from "./support/fake-host";

const WG_KEY = "yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=";

// The socket line handler, run against a fake host where every command exits with the given code.
// The argv of the active-units list that quadlet.apply reads before it writes: a unit that runs is refused.
const LIST_UNITS = [
  "systemctl",
  "list-units",
  "--type=service",
  "--state=active,activating,deactivating,reloading",
  "--plain",
  "--no-legend",
  "--no-pager",
];
const DAEMON_RELOAD = ["systemctl", "daemon-reload"];

const hostFor = (exitCode = 0) => {
  const host = fakeHost(() => ({ exitCode, output: "" }));
  const handle = (line: string): Promise<string> =>
    Effect.runPromise(handleLine(line).pipe(Effect.provide(host.layer)));
  return { handle, calls: host.calls, files: host.files };
};

const digest = `sha256:${"a".repeat(64)}`;
const unit = renderReplicaUnit({
  name: "api-1",
  image: `registry.internal/app@${digest}`,
  ip: "10.96.0.34",
  network: "prod-app",
  memoryMb: 256,
  pidsLimit: 256,
  uid: 10000,
  command: ["sleep", "86400"],
  env: {},
});

test("an operation outside the closed list is refused and the executor is never called", async () => {
  const { handle, calls, files } = hostFor();
  for (const line of [
    '{"op":"run","args":["sh","-c","id"]}',
    '{"op":"exec","cmd":"id"}',
    '{"op":"quadlet.delete","unit":"api-1"}',
  ]) {
    const decoded = decodeRequest(line);
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error.kind).toBe("unknown-operation");
    const response = JSON.parse(await handle(line));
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
  if (decoded.ok && decoded.value.op === "wireguard.apply") {
    const plan = planWireguard(decoded.value.config, WG_KEY);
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

// A staged key over an old file of the same name: the runner removes the old file before it writes the key, so the key
// is never written under the old permissions (writeFileString applies the mode only when it creates a file).
test("wireguard apply removes an old staged file before writing the key at 0600", async () => {
  const host = fakeHost(undefined, {}, { "wireguard-key": WG_KEY });
  const staged = "/run/scalia/wg.conf";
  host.present.add(staged);
  host.modes.set(staged, 0o644);
  const config = "[Interface]\nAddress = 10.200.0.11/32\nMTU = 1420\n[Peer]\nPublicKey = x\n";
  const decoded = decodeRequest(JSON.stringify({ op: "wireguard.apply", config }));
  expect(decoded.ok).toBe(true);
  if (!decoded.ok || decoded.value.op !== "wireguard.apply") return;
  await Effect.runPromise(
    runOperation(decoded.value).pipe(Effect.provide(host.layer), Effect.asVoid),
  );
  // The key's write landed on a file with mode 0600, not on the old 0644 file.
  expect(host.writtenModes.filter(([path]) => path === staged)).toEqual([[staged, 0o600]]);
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
  const { handle, calls, files } = hostFor();
  const line = JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents: unit });
  const response = JSON.parse(await handle(line));
  expect(response).toEqual({ ok: true, op: "quadlet.apply" });
  expect(files).toEqual([["/etc/containers/systemd/api-1.container", unit]]);
  // Old expectation: [["systemctl", "daemon-reload"]]. The running check of quadlet.apply lists the active units first.
  expect(calls).toEqual([LIST_UNITS, DAEMON_RELOAD]);
});

test("service.start and service.stop map to systemctl argv arrays, never a string", async () => {
  const { handle, calls } = hostFor();
  await handle('{"op":"service.start","unit":"api-1"}');
  await handle('{"op":"service.stop","unit":"api-1"}');
  expect(calls).toEqual([
    ["systemctl", "start", "api-1.service"],
    ["systemctl", "stop", "api-1.service"],
  ]);
});

test("a non-zero exit is refused as an executor error with the command's output", async () => {
  const { handle, calls } = hostFor(1);
  const response = JSON.parse(
    await handle(JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents: unit })),
  );
  expect(response.ok).toBe(false);
  expect(response.kind).toBe("executor");
  // Old expectation: [["systemctl", "daemon-reload"]]. Every command fails here, so the active-units list refuses first and
  // no reload is reached.
  expect(response.cause).toMatch(/could not list the active units/);
  expect(calls).toEqual([LIST_UNITS]);
});

const UNIT_PATH = `${QUADLET_DIR}/api-1.container`;
const otherDigest = `sha256:${"c".repeat(64)}`;
const previousUnit = renderReplicaUnit({
  name: "api-1",
  image: `registry.internal/app@${otherDigest}`,
  ip: "10.96.0.34",
  network: "prod-app",
  memoryMb: 256,
  pidsLimit: 256,
  uid: 10000,
  command: ["sleep", "86400"],
  env: {},
});

test("a quadlet.apply whose unit has two Image lines is refused before anything is written", async () => {
  const { handle, calls, files } = hostFor();
  const doubled = unit.replace(
    "[Container]\n",
    `[Container]\nImage=registry.internal/app@${otherDigest}\n`,
  );
  const response = JSON.parse(
    await handle(JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents: doubled })),
  );
  expect(response.ok).toBe(false);
  expect(response.kind).toBe("executor");
  expect(response.cause).toMatch(/has 2 Image= line\(s\)/);
  expect(response.fix.length).toBeGreaterThan(0);
  expect(files).toEqual([]);
  expect(calls).toEqual([]);
});

test("a failed daemon-reload puts the previous unit back and refuses the apply", async () => {
  const host = fakeHost(
    // Only the reload fails: the active-units list before the write answers normally.
    (args) => ({ exitCode: args[1] === "daemon-reload" ? 1 : 0, output: "generator failed" }),
    { [UNIT_PATH]: previousUnit },
  );
  const response = JSON.parse(
    await Effect.runPromise(
      handleLine(JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents: unit })).pipe(
        Effect.provide(host.layer),
      ),
    ),
  );
  expect(response.ok).toBe(false);
  expect(response.kind).toBe("executor");
  expect(response.cause).toMatch(/daemon-reload exited 1/);
  expect(response.cause).toMatch(/previous unit file is back in place/);
  // The new unit was written, then the previous bytes were written back over it; nothing was removed.
  expect(host.files).toEqual([
    [UNIT_PATH, unit],
    [UNIT_PATH, previousUnit],
  ]);
  expect(host.removed).toEqual([]);
});

test("a quadlet.apply with a key outside the replica allow-list is refused before anything is written", async () => {
  const otherImage = `registry.internal/other@sha256:${"d".repeat(64)}`;
  const cases: ReadonlyArray<readonly [string, string, RegExp]> = [
    [
      "Mount= of another image",
      unit.replace("[Container]\n", `[Container]\nMount=type=image,source=${otherImage}\n`),
      /Mount in \[Container\]/,
    ],
    [
      "PodmanArgs with a mount",
      unit.replace(
        "PodmanArgs=--runtime=runsc",
        `PodmanArgs=--mount=type=image,source=${otherImage}`,
      ),
      /PodmanArgs=--mount/,
    ],
    [
      "a Volume that names an image",
      unit.replace("[Container]\n", `[Container]\nVolume=${otherImage}:/data\n`),
      /Volume=registry\.internal/,
    ],
  ];
  for (const [name, contents, cause] of cases) {
    const { handle, calls, files } = hostFor();
    const response = JSON.parse(
      await handle(JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents })),
    );
    expect(response.ok, name).toBe(false);
    expect(response.kind, name).toBe("executor");
    expect(response.cause, name).toMatch(cause);
    expect(response.fix.length, name).toBeGreaterThan(0);
    expect(files, name).toEqual([]);
    expect(calls, name).toEqual([]);
  }
});

test("a failed daemon-reload with no previous unit removes the new file", async () => {
  // Only the reload fails: the active-units list before the write answers normally.
  const host = fakeHost((args) => ({
    exitCode: args[1] === "daemon-reload" ? 1 : 0,
    output: "generator failed",
  }));
  const response = JSON.parse(
    await Effect.runPromise(
      handleLine(JSON.stringify({ op: "quadlet.apply", unit: "api-1", contents: unit })).pipe(
        Effect.provide(host.layer),
      ),
    ),
  );
  expect(response.ok).toBe(false);
  expect(response.kind).toBe("executor");
  expect(host.files).toEqual([[UNIT_PATH, unit]]);
  expect(host.removed).toEqual([UNIT_PATH]);
});

// replica.logs is refused until secrets.restore has run in this process, and served after it. The flag is per process: each
// Effect.provide builds a new layer, so the requests of one test run inside one provided program.
const LOGS_LINE = JSON.stringify({ op: "replica.logs", replicaId: "rep-1", limit: 10 });
const RESTORE_LINE = '{"op":"secrets.restore"}';
const PODMAN_OUTPUT = "2026-11-28T12:00:00.000000000Z first line";

test("replica.logs is refused before secrets.restore has run, and served after it, even when the VM has no secret", async () => {
  const host = fakeHost((args) =>
    args[0] === "podman" ? { exitCode: 0, output: PODMAN_OUTPUT } : { exitCode: 0, output: "" },
  );
  const [before, restored, after] = await Effect.runPromise(
    Effect.gen(function* () {
      const refused = yield* handleLine(LOGS_LINE);
      const restore = yield* handleLine(RESTORE_LINE);
      const served = yield* handleLine(LOGS_LINE);
      return [refused, restore, served] as const;
    }).pipe(Effect.provide(host.layer)),
  );
  expect(JSON.parse(before)).toEqual({
    ok: false,
    kind: "executor",
    cause:
      "agent-exec has not restored its secrets since it started, so its redactor does not know their values",
    fix: "run secrets.restore first; agent-net retries the read",
  });
  expect(JSON.parse(restored)).toEqual({ ok: true, op: "secrets.restore" });
  expect(JSON.parse(after)).toMatchObject({ ok: true, op: "replica.logs" });
  expect(JSON.parse(after).lines.map((line: { line: string }) => line.line)).toEqual([
    "first line",
  ]);
  // The refused read never reached podman: only the served one ran it.
  expect(host.calls.filter((call) => call[0] === "podman").length).toBe(1);
});

test("the restored flag is per process: a new host layer starts false and refuses replica.logs again", async () => {
  const host = fakeHost((args) =>
    args[0] === "podman" ? { exitCode: 0, output: PODMAN_OUTPUT } : { exitCode: 0, output: "" },
  );
  await Effect.runPromise(handleLine(RESTORE_LINE).pipe(Effect.provide(host.layer)));
  const second = JSON.parse(
    await Effect.runPromise(handleLine(LOGS_LINE).pipe(Effect.provide(host.layer))),
  );
  expect(second).toMatchObject({ ok: false, kind: "executor" });
  expect(host.calls.filter((call) => call[0] === "podman").length).toBe(0);
});
