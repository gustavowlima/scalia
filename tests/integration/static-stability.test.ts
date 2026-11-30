import { expect, test } from "bun:test";
import { renderReplicaUnit } from "../../packages/contracts/src/replica-unit";

// Static stability (T063, FR-US4, RNF-14): with the panel stopped and the VM rebooted, the apps come back within
// 5 minutes, from the saved state on the VM and without the panel. The test runs on the host (macOS), not in the VM,
// because it reboots the VM it drives. Every step is an `orb -m <vm> -u root` command with an argv array.
//
// Run: SCALIA_VM_TESTS=1 SCALIA_STABILITY_VM=scalia-spike bun test tests/integration/static-stability.test.ts
// SCALIA_STABILITY_MODE=orb-restart reboots the VM from the host with `orb restart`: the exec session comes back after
// the boot, so the probe can see the replica. SCALIA_STABILITY_MODE=reboot runs `systemctl reboot` inside the VM; on
// OrbStack the exec session does not come back after that, so the probe cannot observe the result (kept for the record).
// SCALIA_STABILITY_MODE=restart does not reboot: it stops the replica and restarts the two agent units, which is the
// same boot recovery without a boot.
// The test leaves the two agent units enabled, as the image's preset does, and removes what it created otherwise.

const enabled = process.env.SCALIA_VM_TESTS === "1";
const VM = process.env.SCALIA_STABILITY_VM ?? "scalia-spike";
const MODE = process.env.SCALIA_STABILITY_MODE ?? "reboot";
const BUDGET_MS = 300_000;

const UNIT = "static-stability";
const UNIT_FILE = `/etc/containers/systemd/${UNIT}.container`;
const NETWORK = "scalia-static-net";
const SUBNET = "10.233.0.0/24";
const IP = "10.233.0.10";
const PORT = 8080;
const BODY = "static-stability-ok";
// The image the replica tests use (quadlet, replica-ops tests), pinned by digest and already on the VM.
const IMAGE =
  "docker.io/library/alpine@sha256:45e09956dc667c5eff3583c9d94830261fb1ca0be10a0a7db36266edf5de9e1d";
const STATE_DIR = "/var/lib/scalia/state";
const DESIRED = `${STATE_DIR}/desired.json`;
const AGENT_UNITS = ["scalia-agent-exec.service", "scalia-agent-net.service"];

type Out = { readonly code: number; readonly out: string };

// One root command in the VM. Stdin is passed when given; the command is an argv array, never a shell string.
const vm = async (argv: readonly string[], input?: string): Promise<Out> => {
  const proc = Bun.spawn(["orb", "-m", VM, "-u", "root", ...argv], {
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out: `${out}${err}`.trim() };
};

const must = async (argv: readonly string[], input?: string): Promise<string> => {
  const result = await vm(argv, input);
  if (result.code !== 0) throw new Error(`${argv.join(" ")} exited ${result.code}: ${result.out}`);
  return result.out;
};

const restartMachine = async (): Promise<void> => {
  const proc = Bun.spawn(["orb", "restart", VM], { stdout: "pipe", stderr: "pipe" });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`orb restart ${VM} exited ${code}`);
};

const bootId = async (): Promise<string | undefined> => {
  const result = await vm(["cat", "/proc/sys/kernel/random/boot_id"]);
  return result.code === 0 ? result.out : undefined;
};

// The replica answers on its port with the body it was started with. The probe runs in the VM, next to the bridge.
const replicaServing = async (): Promise<boolean> => {
  const result = await vm(["curl", "-fsS", "--max-time", "3", `http://${IP}:${PORT}/index.html`]);
  return result.code === 0 && result.out.includes(BODY);
};

const waitUntil = async (check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await Bun.sleep(1000);
  }
  return false;
};

const agentLogSaysRestored = async (): Promise<boolean> => {
  const result = await vm(["journalctl", "-u", "scalia-agent-net", "--no-pager", "-n", "400"]);
  return result.out.includes("boot applied saved state version 1");
};

const setup = async (): Promise<void> => {
  await must(["mkdir", "-p", STATE_DIR]);
  await must(["chown", "scalia-agent:scalia-agent", STATE_DIR]);
  // Saved desired state: one replica, by id and digest-pinned image. Boot recovery reads this file, not the panel.
  const desired = { version: 1, replicas: [{ id: UNIT, image: IMAGE }] };
  await must(["sh", "-c", `cat > ${DESIRED}`], JSON.stringify(desired, null, 2));
  await must(["chown", "scalia-agent:scalia-agent", DESIRED]);
  const network = await vm(["podman", "network", "exists", NETWORK]);
  if (network.code !== 0) await must(["podman", "network", "create", "--subnet", SUBNET, NETWORK]);
  const unit = renderReplicaUnit({
    name: UNIT,
    image: IMAGE,
    ip: IP,
    network: NETWORK,
    memoryMb: 64,
    pidsLimit: 256,
    env: {},
    uid: 10000,
    // The pinned alpine image has busybox nc but no httpd applet: each connection gets one HTTP/1.0 answer.
    command: [
      "sh",
      "-c",
      `while true; do printf 'HTTP/1.0 200 OK\\r\\n\\r\\n${BODY}\\n' | nc -l -p ${PORT} >/dev/null; done`,
    ],
  });
  await must(["sh", "-c", `cat > ${UNIT_FILE}`], unit);
  await must(["systemctl", "daemon-reload"]);
  // The two agent units start at boot in the image (preset); enable them here so the reboot starts them.
  await must(["systemctl", "enable", ...AGENT_UNITS]);
  await must(["systemctl", "restart", ...AGENT_UNITS]);
  await must(["systemctl", "start", `${UNIT}.service`]);
};

const teardown = async (): Promise<void> => {
  await vm(["systemctl", "stop", `${UNIT}.service`]);
  await vm(["rm", "-f", UNIT_FILE, DESIRED]);
  await vm(["systemctl", "daemon-reload"]);
  await vm(["podman", "rm", "-f", "-t", "0", UNIT]);
  await vm(["podman", "network", "rm", "-f", NETWORK]);
};

test.skipIf(!enabled)(
  "with the panel stopped, the apps come back within 5 minutes after a VM reboot",
  async () => {
    expect(["reboot", "orb-restart", "restart"]).toContain(MODE);
    await setup();
    try {
      // Before the event: the replica runs, the agent runs, and nothing listens on the panel port (no panel).
      // A gVisor replica takes a few seconds to listen, so the pre-check polls instead of sleeping for a fixed time.
      expect(await waitUntil(replicaServing, 60_000)).toBe(true);
      const listeners = await must(["ss", "-ltn"]);
      expect(listeners).not.toContain(":8443 ");
      const bootBefore = await bootId();
      expect(bootBefore).toBeDefined();

      const start = Date.now();
      if (MODE === "orb-restart") {
        // A machine restart from the host: the boot id check below sees the new boot once exec is back.
        await restartMachine();
      } else if (MODE === "reboot") {
        // The reboot drops the exec session; its exit code does not matter, the boot id check below does.
        await vm(["systemctl", "reboot"]);
      } else {
        await must(["systemctl", "stop", `${UNIT}.service`]);
        await must(["systemctl", "restart", ...AGENT_UNITS]);
      }

      let restoredMs: number | undefined;
      while (Date.now() - start < BUDGET_MS) {
        const bootNow = await bootId();
        const rebooted = MODE === "restart" || (bootNow !== undefined && bootNow !== bootBefore);
        if (rebooted && (await replicaServing())) {
          restoredMs = Date.now() - start;
          break;
        }
        await Bun.sleep(2000);
      }

      const seconds = restoredMs === undefined ? undefined : (restoredMs / 1000).toFixed(1);
      process.stdout.write(
        `static-stability: mode=${MODE} vm=${VM} restored_after=${seconds ?? "not within budget"} s\n`,
      );
      expect(restoredMs).toBeDefined();
      expect(restoredMs).toBeLessThanOrEqual(BUDGET_MS);
      // The replica came back from the saved state, not from a manual start.
      expect(await agentLogSaysRestored()).toBe(true);
      expect(await vm(["systemctl", "is-active", `${UNIT}.service`])).toMatchObject({ code: 0 });
    } finally {
      await teardown();
    }
  },
  900_000,
);
