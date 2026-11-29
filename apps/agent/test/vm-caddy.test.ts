import { afterAll, beforeAll, expect, test } from "bun:test";
import { asResult, onHost, runCommand, runOperation } from "@/exec/agent-exec";

// The edge config reload through the agent (T042): caddy.reload loads a new config through the admin API on a unix
// socket, with no restart and no port closed. It runs inside the OrbStack VM (scalia-spike), as root, with
// SCALIA_VM_TESTS=1. The VM's Caddy is the Ubuntu archive build 2.11.4 (the spike pinned 2.11.9; the VM's apt candidate
// is 2.6.2, which does not run the same reload path). Caddy runs as a transient systemd unit, as the edge does in
// production: `caddy start` does not return on this VM, so the test does not use it.
const enabled = process.env.SCALIA_VM_TESTS === "1";
const adminSocket = "/run/caddy/admin.sock";
const unit = "scalia-vm-caddy-test";
const port = 18080;

const config = (body: string): Record<string, unknown> => ({
  admin: { listen: `unix/${adminSocket}` },
  apps: {
    http: {
      servers: {
        edge: {
          listen: [`127.0.0.1:${port}`],
          routes: [{ handle: [{ handler: "static_response", status_code: 200, body }] }],
        },
      },
    },
  },
});

const fetchBody = async (): Promise<string> => {
  const response = await fetch(`http://127.0.0.1:${port}/`);
  return response.text();
};

beforeAll(async () => {
  if (!enabled) return;
  await onHost(runCommand(["mkdir", "-p", "/run/scalia"]));
  await Bun.write("/run/scalia/caddy-v1.json", JSON.stringify(config("v1")));
  // A leftover unit from an interrupted run is stopped first, so the name is free.
  await onHost(runCommand(["systemctl", "stop", unit]));
  const started = await onHost(
    runCommand([
      "systemd-run",
      `--unit=${unit}`,
      "--collect",
      // The edge unit (images/bootc/app/config/systemd/scalia-caddy.service) creates /run/caddy through its
      // RuntimeDirectory; systemd-run must do the same, or the admin socket has no directory to bind in.
      "--property=RuntimeDirectory=caddy",
      "caddy",
      "run",
      "--config",
      "/run/scalia/caddy-v1.json",
    ]),
  );
  if (started.exitCode !== 0) throw new Error(`systemd-run failed: ${started.output}`);
  // The admin socket appears once Caddy has loaded the first config; the first request waits for it.
  for (let attempt = 0; attempt < 50; attempt++) {
    if ((await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined))?.ok) return;
    await Bun.sleep(100);
  }
  throw new Error(`caddy did not serve on ${port}`);
}, 60_000);

afterAll(async () => {
  if (!enabled) return;
  await onHost(runCommand(["systemctl", "stop", unit]));
  await onHost(runCommand(["rm", "-f", adminSocket]));
});

test.skipIf(!enabled)(
  "the agent reloads the edge config through the admin socket, and the new answer is served",
  async () => {
    expect(await fetchBody()).toBe("v1");

    const reloaded = await onHost(
      asResult(runOperation({ op: "caddy.reload", config: config("v2") })),
    );
    expect(reloaded.ok).toBe(true);
    expect(await fetchBody()).toBe("v2");

    // A config the server refuses is not applied: the previous one keeps serving.
    const broken = await onHost(
      asResult(
        runOperation({
          op: "caddy.reload",
          config: { apps: { http: { servers: "not-a-server" } } },
        }),
      ),
    );
    expect(broken.ok).toBe(false);
    expect(await fetchBody()).toBe("v2");
  },
  60_000,
);
