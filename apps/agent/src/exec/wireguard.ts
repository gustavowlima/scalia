// WireGuard apply (T032, ADR-012, ADR-023). The panel sends the config without a private key. The agent opens its own
// key from the sealed vault, writes the full config to a tmpfs file (0600), syncs the interface, sets the address and
// MTU with ip, and removes the file again. The key never reaches a log, a response or a disk outside tmpfs.

import type { WireguardOperation } from "@scalia/contracts";
import { Effect } from "effect";
import { CommandRunner } from "@/exec/command";
import type { Plan } from "@/exec/plan";
import { Redactor } from "@/exec/redact";
import { SealVault } from "@/exec/seal";
import type { Refusal } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export const WG_KEY_NAME = "wireguard-key";
// The panel's last mesh config (no private key), sealed on each apply: agent-exec re-applies it when it starts, so the mesh
// comes back after a reboot with the panel off (bug mesh-lost-on-reboot; the interface lives only in the kernel).
export const WG_CONFIG_NAME = "wireguard-config";
// ponytail: fixed interface name and staging file; a second WireGuard interface needs the name in the operation.
const WG_INTERFACE = "wg0";
const WG_STAGED = "/run/scalia/wg.conf";
const WgAddress = /^Address = ([0-9a-fA-F.:/]+)$/m;
const WgMtu = /^MTU = (\d{3,5})$/m;
// Lines the wg tool rejects or the agent sets itself; the staged file keeps the rest.
const SET_BY_AGENT = /^(Address|MTU|DNS|SaveConfig|PrivateKey)\s*=/;
const WG_KEY = /^[A-Za-z0-9+/]{43}=$/;
const CIDR = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;

export type WireguardRefusal = Refusal<"no-key" | "key-unusable" | "key-command">;

// Pure: the staged file and the three commands. The key is a parameter, so the planner never reads it itself.
export const planWireguard = (config: string, privateKey: string): Plan => {
  if (!WG_KEY.test(privateKey)) throw new Error("wireguard key is not a 32-byte base64 value");
  const address = config.match(WgAddress)?.[1] ?? "";
  const mtu = config.match(WgMtu)?.[1] ?? "";
  const staged = config
    .split("\n")
    .filter((line) => !SET_BY_AGENT.test(line))
    .join("\n")
    .replace("[Interface]\n", `[Interface]\nPrivateKey = ${privateKey}\n`);
  // Each peer's AllowedIPs (its mesh address and replica block) is routed through wg0 (spec wireguard-mesh, FR-003).
  const allowed = [
    ...new Set(
      config
        .split("\n")
        .filter((line) => line.startsWith("AllowedIPs = "))
        .flatMap((line) =>
          line
            .slice("AllowedIPs = ".length)
            .split(",")
            .map((cidr) => cidr.trim()),
        )
        .filter((cidr) => CIDR.test(cidr)),
    ),
  ];
  return {
    files: [{ path: WG_STAGED, contents: staged, mode: 0o600 }],
    commands: [
      // The interface is made on the first apply; on a later one it exists, which is the desired state (firstMayExist).
      ["ip", "link", "add", "dev", WG_INTERFACE, "type", "wireguard"],
      ["wg", "syncconf", WG_INTERFACE, WG_STAGED],
      ["ip", "address", "replace", address, "dev", WG_INTERFACE],
      ["ip", "link", "set", "dev", WG_INTERFACE, "mtu", mtu],
      ["ip", "link", "set", "dev", WG_INTERFACE, "up"],
      ...allowed.map((cidr) => ["ip", "route", "replace", cidr, "dev", WG_INTERFACE]),
    ],
    firstMayExist: true,
    removeAfter: [WG_STAGED],
  };
};

// The key from the sealed vault, made known to the redactor before anything runs with it.
const openKey = Effect.gen(function* () {
  const vault = yield* SealVault;
  const redactor = yield* Redactor;
  const key = yield* vault
    .open(WG_KEY_NAME)
    .pipe(
      Effect.mapError(
        (error): WireguardRefusal =>
          fail(
            "no-key",
            `the WireGuard key could not be opened: ${error.cause}`,
            "run wireguard provisioning on this VM first, then apply again",
          ).error,
      ),
    );
  yield* redactor.remember([key]);
  return key;
});

// The apply's plan: the config from the operation plus the sealed key.
export const wireguardPlan = (
  op: WireguardOperation,
): Effect.Effect<Plan, WireguardRefusal, SealVault | Redactor> =>
  Effect.gen(function* () {
    const key = yield* openKey;
    const plan = yield* Effect.try({
      try: () => planWireguard(op.config, key),
      catch: (error): WireguardRefusal =>
        fail("key-unusable", message(error), "re-provision the WireGuard key, then apply again")
          .error,
    });
    const vault = yield* SealVault;
    yield* vault
      .seal(WG_CONFIG_NAME, op.config)
      .pipe(
        Effect.mapError(
          (error): WireguardRefusal =>
            fail(
              "key-unusable",
              `the mesh config could not be sealed: ${error.cause}`,
              "check the sealed vault on this VM, then apply again",
            ).error,
        ),
      );
    return plan;
  });

// Provisioning (first boot of a VM): reuse the sealed key, or generate one with `wg genkey` and seal it. Returns the
// public key the panel needs to peer with this VM. The private key goes to `wg pubkey` on stdin, never on argv.
export const provisionWireguardKey: Effect.Effect<
  { readonly publicKey: string },
  WireguardRefusal,
  CommandRunner | SealVault | Redactor
> = Effect.gen(function* () {
  const vault = yield* SealVault;
  const runner = yield* CommandRunner;
  const redactor = yield* Redactor;
  const present = yield* vault
    .exists(WG_KEY_NAME)
    .pipe(
      Effect.mapError(
        (error): WireguardRefusal => fail("key-command", error.cause, error.fix).error,
      ),
    );
  const key = present
    ? yield* openKey
    : yield* Effect.gen(function* () {
        const generated = yield* runner.run(["wg", "genkey"]);
        if (generated.exitCode !== 0 || !WG_KEY.test(generated.output))
          return yield* Effect.fail(
            fail(
              "key-command",
              `wg genkey exited ${generated.exitCode}`,
              "install wireguard-tools and retry",
            ).error,
          );
        yield* vault
          .seal(WG_KEY_NAME, generated.output)
          .pipe(
            Effect.mapError(
              (error): WireguardRefusal => fail("key-command", error.cause, error.fix).error,
            ),
          );
        yield* redactor.remember([generated.output]);
        return generated.output;
      });
  const derived = yield* runner.run(["wg", "pubkey"], `${key}\n`);
  if (derived.exitCode !== 0 || !WG_KEY.test(derived.output))
    return yield* Effect.fail(
      fail(
        "key-command",
        `wg pubkey exited ${derived.exitCode}`,
        "check the sealed key with wg pubkey and re-provision if it is damaged",
      ).error,
    );
  return { publicKey: derived.output };
});
