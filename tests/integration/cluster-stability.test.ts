import { expect, test } from "bun:test";

// Static stability across machines (T063, FR-US4, RNF-14): with the panel stopped, a worker and then the edge are rebooted,
// and the app answers again on its public domain within 5 minutes each time, from the state the VMs keep (replica units, the
// sealed mesh config, the edge's Caddy config and certificates). static-stability.test.ts proves one VM in isolation; this
// test proves the path a user takes: the edge, over the WireGuard mesh, to a replica on a worker.
//
// It drives an existing cluster (specs/001-foundation-mvp/e2e-orbstack.md) from the host with `orb`. Run:
//   SCALIA_CLUSTER_TESTS=1 SCALIA_CLUSTER_PANEL=scalia-ctl SCALIA_CLUSTER_WORKER=scalia-w1 SCALIA_CLUSTER_EDGE=scalia-edge \
//   SCALIA_CLUSTER_CLIENT=scalia-spike SCALIA_CLUSTER_HOST=app.scalia-e2e.test SCALIA_CLUSTER_EDGE_IP=192.168.139.132 \
//   bun test tests/integration/cluster-stability.test.ts
// The panel units are started again at the end, whatever the result.

const enabled = process.env.SCALIA_CLUSTER_TESTS === "1";
const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};
const BUDGET_MS = 300_000;
const PANEL_UNITS = ["scalia-panel.service", "scalia-panel-proxy.service"];

type Out = { readonly code: number; readonly out: string };

const run = async (argv: readonly string[]): Promise<Out> => {
  const proc = Bun.spawn([...argv], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out: `${out}${err}`.trim() };
};

const on = (machine: string, argv: readonly string[]) =>
  run(["orb", "-m", machine, "-u", "root", ...argv]);

// One request from the client machine to the edge, resolving the domain to the edge's address. -k: the test CA (Pebble)
// is not in the client's store; the certificate itself is checked by the e2e evidence, not here.
const answers = async (): Promise<boolean> => {
  const host = env("SCALIA_CLUSTER_HOST");
  const result = await on(env("SCALIA_CLUSTER_CLIENT"), [
    "curl",
    "-sk",
    "-o",
    "/dev/null",
    "-w",
    "%{http_code}",
    "--max-time",
    "3",
    "--resolve",
    `${host}:443:${env("SCALIA_CLUSTER_EDGE_IP")}`,
    `https://${host}/`,
  ]);
  return result.out === "200";
};

// Reboots the machine and waits until the app answers again; resolves with the time it took.
const rebootAndWait = async (machine: string): Promise<number> => {
  const started = Date.now();
  const restarted = await run(["orb", "restart", machine]);
  if (restarted.code !== 0) throw new Error(`orb restart ${machine} failed: ${restarted.out}`);
  while (Date.now() - started < BUDGET_MS) {
    if (await answers()) return Date.now() - started;
    await Bun.sleep(2_000);
  }
  throw new Error(`the app did not answer within ${BUDGET_MS / 1000} s after ${machine} rebooted`);
};

test.skipIf(!enabled)(
  "with the panel stopped, the app answers on its domain within 5 minutes after a worker and then the edge reboot",
  async () => {
    const panel = env("SCALIA_CLUSTER_PANEL");
    // Precondition: the app serves before anything is stopped. Up to 30 s, so a request lost to a reload just before the run
    // does not fail the test.
    let serving = false;
    for (let tries = 0; tries < 15 && !serving; tries += 1) {
      serving = await answers();
      if (!serving) await Bun.sleep(2_000);
    }
    expect(serving).toBe(true);
    await on(panel, ["systemctl", "stop", ...PANEL_UNITS]);
    try {
      expect((await on(panel, ["systemctl", "is-active", "scalia-panel.service"])).out).not.toBe(
        "active",
      );
      const worker = await rebootAndWait(env("SCALIA_CLUSTER_WORKER"));
      const edge = await rebootAndWait(env("SCALIA_CLUSTER_EDGE"));
      expect(worker).toBeLessThan(BUDGET_MS);
      expect(edge).toBeLessThan(BUDGET_MS);
      // The worker rejoined the mesh by itself (bug mesh-lost-on-reboot).
      expect((await on(env("SCALIA_CLUSTER_WORKER"), ["ip", "link", "show", "wg0"])).code).toBe(0);
    } finally {
      await on(panel, ["systemctl", "start", ...PANEL_UNITS]);
    }
  },
  2 * BUDGET_MS + 60_000,
);
