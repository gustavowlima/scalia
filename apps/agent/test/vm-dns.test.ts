import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { onHost, runCommand } from "@/exec/agent-exec";
import { type AddressSets, serveGateways, upstreamFromResolvConf } from "@/net/dns";

// T051 on a real VM (scalia-spike, root, SCALIA_VM_TESTS=1): the agent's DNS listens on a pair bridge's gateway, a replica on
// that bridge resolves an internal name and has an external name forwarded, and a container on the same bridge that is not a
// replica of any set gets NXDOMAIN for internal names and REFUSED for external ones (no open resolver).
const enabled = process.env.SCALIA_VM_TESTS === "1";
const NETWORK = "scalia-dnstest";
const GATEWAY = "10.97.0.1";
const REPLICA = "10.97.0.2";
const STRANGER = "10.97.0.3";
const IMAGE = "docker.io/library/alpine:3.20";
const sets: AddressSets = { "web.prod": [{ service: "api", ip: REPLICA, healthy: true }] };

const run = (args: ReadonlyArray<string>) => onHost(runCommand([...args]));
const lookup = async (ip: string, name: string) =>
  (
    await run([
      "podman",
      "run",
      "--rm",
      "--network",
      NETWORK,
      "--ip",
      ip,
      IMAGE,
      "nslookup",
      name,
      GATEWAY,
    ])
  ).output;

let fiber: Fiber.Fiber<never, never> | undefined;

beforeAll(async () => {
  if (!enabled) return;
  await run(["podman", "network", "rm", "-f", NETWORK]);
  await run([
    "podman",
    "network",
    "create",
    "--driver",
    "bridge",
    "--subnet",
    "10.97.0.0/27",
    "--gateway",
    GATEWAY,
    "--disable-dns",
    NETWORK,
  ]);
  // The bridge interface exists while a container is on it, as replicas keep it up in production: one stays for the test.
  await run([
    "podman",
    "run",
    "-d",
    "--name",
    `${NETWORK}-keeper`,
    "--network",
    NETWORK,
    "--ip",
    "10.97.0.20",
    IMAGE,
    "sleep",
    "600",
  ]);
  const upstream = upstreamFromResolvConf(await Bun.file("/etc/resolv.conf").text());
  fiber = Effect.runFork(
    serveGateways(
      () => sets,
      upstream,
      (message) => Effect.logWarning(message),
      53,
      undefined,
    ),
  );
  await Bun.sleep(1500);
});

afterAll(async () => {
  if (!enabled) return;
  if (fiber !== undefined) await Effect.runPromise(Fiber.interrupt(fiber));
  await run(["podman", "rm", "-f", "-t", "0", `${NETWORK}-keeper`]);
  await run(["podman", "network", "rm", "-f", NETWORK]);
});

test.skipIf(!enabled)(
  "a replica resolves its internal name and has an external name forwarded",
  async () => {
    expect(await lookup(REPLICA, "api.prod.web.internal")).toContain(REPLICA);
    expect(await lookup(REPLICA, "example.com")).toMatch(/Address:\s*\d+\.\d+\.\d+\.\d+/);
  },
  120_000,
);

test.skipIf(!enabled)(
  "a container that is not a replica gets NXDOMAIN inside and REFUSED outside",
  async () => {
    expect(await lookup(STRANGER, "api.prod.web.internal")).toMatch(/NXDOMAIN|can't find/);
    expect(await lookup(STRANGER, "example.com")).toMatch(/REFUSED|can't find/);
  },
  120_000,
);
