// The local queries of the exec socket (packages/contracts/src/agent-exec.ts). Each one runs something agent-net cannot run
// itself: the replica list, the sealed secrets at boot, the host facts, the VM's keys, and the identity key of the panel
// link. A query answers with data. A failure is an executor refusal with the cause and fix of the step that failed;
// handleLine redacts it before it is written.

import type { ExecQuery, ExecSuccess, VmPublicKeys } from "@scalia/contracts";
import { Effect } from "effect";
// Type-only: agent-exec imports this module, so a value import back would be a cycle.
import type { ExecRefusal, HostServices } from "@/exec/agent-exec";
import { collectAllFacts } from "@/exec/database-facts";
import { probeFacts, probeHardware } from "@/exec/host-probe";
import {
  DELIVERY_KEY_NAME,
  IDENTITY_KEY_NAME,
  identityPrivateKey,
  provisionKeyPair,
} from "@/exec/keys";
import { Redactor } from "@/exec/redact";
import { writeRegistryCredentials } from "@/exec/registry";
import { readReplicaStats } from "@/exec/replica-stats";
import { listReplicas } from "@/exec/replicas";
import { restoreSecrets } from "@/exec/secrets";
import { SecretsRestored } from "@/exec/secrets-restored";
import { provisionWireguardKey } from "@/exec/wireguard";
import { readReplicaLogs } from "@/logs/podman";
import { fail } from "@/reconcile/types";

const refuse = (error: { readonly cause: string; readonly fix: string }): ExecRefusal =>
  fail("executor", error.cause, error.fix).error;

// The VM's three keys, made once and sealed (ADR-019, FR-060): WireGuard, delivery and identity. Each one opens from the
// vault when it is already there, so a retried registration gets the same keys. The three are independent, so they run
// together. Only the public halves are returned.
const provisionVmKeys: Effect.Effect<VmPublicKeys, ExecRefusal, HostServices> = Effect.all(
  {
    wireguard: provisionWireguardKey.pipe(Effect.mapError(refuse)),
    delivery: provisionKeyPair(DELIVERY_KEY_NAME, "ECDH").pipe(Effect.mapError(refuse)),
    identity: provisionKeyPair(IDENTITY_KEY_NAME, "ECDSA").pipe(Effect.mapError(refuse)),
  },
  { concurrency: "unbounded" },
).pipe(
  Effect.map(({ wireguard, delivery, identity }) => ({
    deliveryPublicKey: delivery.publicRaw,
    identityPublicPem: identity.publicPem,
    wireguardPublicKey: wireguard.publicKey,
  })),
);

// replica.logs prints container lines the redactor must hide. A secret too short to hide by exact match cannot be hidden, so
// the read is refused, by the secret's name, while any such secret is known (the lines would carry its value). The gate is
// lifted by a new value of at least MIN_EXACT_SECRET_LENGTH and a restart of the agent, which forgets the old one.
const unredactableGate: Effect.Effect<void, ExecRefusal, Redactor> = Effect.gen(function* () {
  const names = yield* (yield* Redactor).unredactable;
  if (names.length === 0) return;
  return yield* Effect.fail(
    refuse({
      cause: `replica.logs is refused: these secrets are too short to be hidden from log lines: ${names.join(", ")}`,
      fix: "lengthen them in the panel, deliver them again, and restart the VM's agent",
    }),
  );
});

// Runs one query. Each branch maps its own failure to the refusal, so the caller sees one shape.
export const runQuery = (
  query: ExecQuery,
): Effect.Effect<ExecSuccess, ExecRefusal, HostServices> => {
  switch (query.op) {
    case "replicas.list":
      return listReplicas.pipe(
        Effect.map(
          (replicas): ExecSuccess => ({ ok: true, op: "replicas.list", replicas: [...replicas] }),
        ),
        Effect.mapError(refuse),
      );
    case "secrets.restore":
      // The flag is set only after a successful restore, so replica.logs stays refused while the redactor knows no values.
      return restoreSecrets.pipe(
        Effect.mapError(refuse),
        Effect.andThen(SecretsRestored.pipe(Effect.flatMap((secrets) => secrets.markRestored))),
        Effect.as({ ok: true, op: "secrets.restore" } satisfies ExecSuccess),
      );
    case "host.probe":
      return Effect.all([probeHardware, probeFacts], { concurrency: "unbounded" }).pipe(
        Effect.map(
          ([{ os, hardware }, facts]): ExecSuccess => ({
            ok: true,
            op: "host.probe",
            os,
            hardware,
            facts,
          }),
        ),
        Effect.mapError(refuse),
      );
    case "keys.provision":
      return provisionVmKeys.pipe(
        Effect.map((keys): ExecSuccess => ({ ok: true, op: "keys.provision", keys })),
      );
    case "replica.logs":
      return unredactableGate.pipe(
        Effect.andThen(readReplicaLogs(query)),
        Effect.map((lines): ExecSuccess => ({ ok: true, op: "replica.logs", lines: [...lines] })),
        Effect.mapError(refuse),
      );
    case "replica.stats":
      return readReplicaStats(query).pipe(
        Effect.map((stats): ExecSuccess => ({ ok: true, op: "replica.stats", stats })),
        Effect.mapError(refuse),
      );
    case "registry.credentials":
      return writeRegistryCredentials(query).pipe(
        Effect.map((): ExecSuccess => ({ ok: true, op: "registry.credentials" })),
        Effect.mapError(refuse),
      );
    case "db.backupFacts":
      return collectAllFacts.pipe(
        Effect.map(
          ({ facts, unreadable }): ExecSuccess => ({
            ok: true,
            op: "db.backupFacts",
            facts: [...facts],
            unreadable: [...unreadable],
          }),
        ),
      );
    case "identity.key":
      return identityPrivateKey.pipe(
        Effect.map((pkcs8): ExecSuccess => ({ ok: true, op: "identity.key", pkcs8 })),
        Effect.mapError(refuse),
      );
  }
};
