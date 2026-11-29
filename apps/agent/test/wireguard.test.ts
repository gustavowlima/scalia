import { expect, test } from "bun:test";
import { Effect } from "effect";
import { asResult, handleLine, reapplyMesh, runOperation } from "@/exec/agent-exec";
import { planWireguard, provisionWireguardKey, wireguardPlan } from "@/exec/wireguard";
import { fakeHost } from "./support/fake-host";

const KEY = "yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=";
const PUBLIC = "Zb3tuRMr8Iy0bG5LZFQ1TqOIZ9sE8JrTCgkGbcYI2Ac=";
const CONFIG = `[Interface]
Address = 10.200.4.5/22
ListenPort = 51820
MTU = 1420

[Peer]
PublicKey = ${PUBLIC}
AllowedIPs = 10.200.8.0/22
`;
const STAGED = "/run/scalia/wg.conf";

test("the staged file carries the agent's key, and no address or MTU", () => {
  const plan = planWireguard(CONFIG, KEY);
  const staged = plan.files[0];
  expect(staged?.path).toBe(STAGED);
  expect(staged?.mode).toBe(0o600);
  expect(staged?.contents.startsWith(`[Interface]\nPrivateKey = ${KEY}\n`)).toBe(true);
  expect(staged?.contents).not.toContain("Address");
  expect(staged?.contents).not.toContain("MTU");
  expect(plan.removeAfter).toEqual([STAGED]);
});

test("a key that is not a 32-byte base64 value is refused by the planner", () => {
  expect(() => planWireguard(CONFIG, "not-a-key")).toThrow();
});

test("the apply runs through the sealed key and removes the staged file", async () => {
  const host = fakeHost(() => ({ exitCode: 0, output: "" }), {}, { "wireguard-key": KEY });
  const result = await Effect.runPromise(
    asResult(runOperation({ op: "wireguard.apply", config: CONFIG })).pipe(
      Effect.provide(host.layer),
    ),
  );
  expect(result.ok).toBe(true);
  // spec wireguard-mesh (FR-003): the interface is made first (an existing one is the desired state), then synced.
  expect(host.calls[0]).toEqual(["ip", "link", "add", "dev", "wg0", "type", "wireguard"]);
  expect(host.calls[1]).toEqual(["wg", "syncconf", "wg0", STAGED]);
  expect(host.files).toEqual([[STAGED, expect.stringContaining(`PrivateKey = ${KEY}`)]]);
  expect(host.modes.get(STAGED)).toBe(0o600);
  expect(host.removed).toContain(STAGED);
});

test("an apply with no sealed key is refused, and nothing runs", async () => {
  const host = fakeHost();
  const response = await Effect.runPromise(
    handleLine(JSON.stringify({ op: "wireguard.apply", config: CONFIG })).pipe(
      Effect.provide(host.layer),
    ),
  );
  const parsed = JSON.parse(response);
  expect(parsed.ok).toBe(false);
  expect(parsed.kind).toBe("executor");
  expect(parsed.cause).toContain("could not be opened");
  expect(host.calls).toEqual([]);
  expect(host.files).toEqual([]);
});

test("a key that a command prints is redacted before it reaches the response", async () => {
  const host = fakeHost(
    () => ({ exitCode: 1, output: `wg: bad key ${KEY}` }),
    {},
    { "wireguard-key": KEY },
  );
  const response = await Effect.runPromise(
    handleLine(JSON.stringify({ op: "wireguard.apply", config: CONFIG })).pipe(
      Effect.provide(host.layer),
    ),
  );
  expect(response).not.toContain(KEY);
  expect(response).toContain("[REDACTED]");
});

test("provisioning generates and seals a key once, and derives the public key from stdin", async () => {
  const host = fakeHost((args) =>
    args[1] === "genkey" ? { exitCode: 0, output: KEY } : { exitCode: 0, output: PUBLIC },
  );
  const first = await Effect.runPromise(provisionWireguardKey.pipe(Effect.provide(host.layer)));
  expect(first).toEqual({ publicKey: PUBLIC });
  expect(host.vault.get("wireguard-key")).toBe(KEY);
  expect(host.calls).toEqual([
    ["wg", "genkey"],
    ["wg", "pubkey"],
  ]);
  // The key goes to wg pubkey on stdin, never on argv.
  expect(host.inputs[1]).toBe(`${KEY}\n`);
  expect(host.calls.flat()).not.toContain(KEY);

  const again = await Effect.runPromise(provisionWireguardKey.pipe(Effect.provide(host.layer)));
  expect(again).toEqual({ publicKey: PUBLIC });
  expect(host.calls.filter((call) => call[1] === "genkey")).toHaveLength(1);
});

test("the wireguard plan refuses a key that is not usable", async () => {
  const host = fakeHost(() => ({ exitCode: 0, output: "" }), {}, { "wireguard-key": "damaged" });
  const outcome = await Effect.runPromise(
    asResult(wireguardPlan({ op: "wireguard.apply", config: CONFIG })).pipe(
      Effect.provide(host.layer),
    ),
  );
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.error.kind).toBe("key-unusable");
});

// spec wireguard-mesh (FR-003): wg0 is brought up and each peer's mesh address and replica block are routed through it.
test("the apply brings wg0 up and routes every peer's allowed IPs through it", () => {
  const config = [
    "[Interface]",
    "Address = 10.200.0.2/32",
    "ListenPort = 51820",
    "MTU = 1420",
    "",
    "[Peer]",
    "PublicKey = " + "A".repeat(43) + "=",
    "Endpoint = 192.168.139.203:51820",
    "AllowedIPs = 10.200.0.3/32, 10.96.4.0/22",
    "",
  ].join("\n");
  const plan = planWireguard(config, KEY);
  expect(plan.commands).toContainEqual(["ip", "link", "set", "dev", "wg0", "up"]);
  expect(plan.commands).toContainEqual(["ip", "route", "replace", "10.200.0.3/32", "dev", "wg0"]);
  expect(plan.commands).toContainEqual(["ip", "route", "replace", "10.96.4.0/22", "dev", "wg0"]);
  expect(plan.firstMayExist).toBe(true);
});

// Bug mesh-lost-on-reboot: wg0 lived only in the kernel, and the image's scalia-wireguard.service needs /run/scalia/wg.conf,
// which the apply removes. A VM rebooted with the panel off came back without the mesh, and the edge could not reach its
// replicas (OrbStack: 503 from the edge after both workers rebooted). The apply seals the panel's config; agent-exec
// re-applies it when it starts.
test("an apply seals the mesh config, and agent-exec re-applies it at start after a reboot", async () => {
  const applied = fakeHost(() => ({ exitCode: 0, output: "" }), {}, { "wireguard-key": KEY });
  await Effect.runPromise(
    runOperation({ op: "wireguard.apply", config: CONFIG }).pipe(Effect.provide(applied.layer)),
  );
  expect(applied.vault.get("wireguard-config")).toBe(CONFIG);

  // After the reboot: no interface and no file, only the sealed copies.
  const rebooted = fakeHost(
    () => ({ exitCode: 0, output: "" }),
    {},
    { "wireguard-key": KEY, "wireguard-config": CONFIG },
  );
  await Effect.runPromise(reapplyMesh.pipe(Effect.provide(rebooted.layer)));
  expect(rebooted.calls[0]).toEqual(["ip", "link", "add", "dev", "wg0", "type", "wireguard"]);
  expect(rebooted.calls[1]).toEqual(["wg", "syncconf", "wg0", STAGED]);

  // A VM that was never sent a mesh config runs nothing at start.
  const fresh = fakeHost(() => ({ exitCode: 0, output: "" }), {}, { "wireguard-key": KEY });
  await Effect.runPromise(reapplyMesh.pipe(Effect.provide(fresh.layer)));
  expect(fresh.calls).toEqual([]);
});
