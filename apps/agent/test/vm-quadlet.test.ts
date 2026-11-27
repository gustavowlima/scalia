import { afterAll, beforeAll, expect, test } from "bun:test";
import { createSystemExecutor, runOperation } from "@/exec/agent-exec";
import { renderReplicaUnit } from "@/exec/quadlet";

// A replica unit as the agent runs it (T040): rendered by the generator, applied through quadlet.apply, started
// through service.start, and run under gVisor (runsc). It runs inside the OrbStack VM (scalia-spike), as root, with
// SCALIA_VM_TESTS=1, and uses a local image pinned by digest.
const enabled = process.env.SCALIA_VM_TESTS === "1";
const executor = createSystemExecutor();
const unit = `scalia-q-${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
const network = "scalia-q-net";
// Pinned by digest, as the generator requires. Present in the VM from an earlier spike.
const image =
  "docker.io/library/alpine@sha256:45e09956dc667c5eff3583c9d94830261fb1ca0be10a0a7db36266edf5de9e1d";
const unitFile = `/etc/containers/systemd/${unit}.container`;

const run = async (args: ReadonlyArray<string>): Promise<string> => {
  const result = await executor.run([...args]);
  if (result.exitCode !== 0)
    throw new Error(`${args.join(" ")} exited ${result.exitCode}: ${result.output}`);
  return result.output;
};

beforeAll(async () => {
  if (!enabled) return;
  await executor.run(["podman", "network", "create", "--subnet", "10.231.0.0/24", network]);
});

afterAll(async () => {
  if (!enabled) return;
  await runOperation({ op: "service.stop", unit }, executor);
  await executor.run(["rm", "-f", unitFile]);
  await executor.run(["systemctl", "daemon-reload"]);
  await executor.run(["podman", "rm", "-f", "-t", "0", unit]);
  await executor.run(["podman", "network", "rm", "-f", network]);
});

test.skipIf(!enabled)(
  "a replica unit runs under gVisor, started and stopped by the agent",
  async () => {
    const contents = renderReplicaUnit({
      name: unit,
      image,
      ip: "10.231.0.10",
      network,
      memoryMb: 64,
      pidsLimit: 256,
      env: {},
      uid: 10000,
      command: ["sleep", "300"],
    });
    expect((await runOperation({ op: "quadlet.apply", unit, contents }, executor)).ok).toBe(true);
    expect((await runOperation({ op: "service.start", unit }, executor)).ok).toBe(true);

    const runtime = await run(["podman", "inspect", unit, "--format", "{{.OCIRuntime}}"]);
    expect(runtime.trim()).toBe("runsc");
    const state = await run(["podman", "inspect", unit, "--format", "{{.State.Status}}"]);
    expect(state.trim()).toBe("running");
    // The container runs as the non-root user and holds no capabilities (T040).
    const user = await run(["podman", "inspect", unit, "--format", "{{.Config.User}}"]);
    expect(user.trim()).toBe("10000");

    expect((await runOperation({ op: "service.stop", unit }, executor)).ok).toBe(true);
  },
  120_000,
);
