// The panel's handlers for AgentRpc (T028). One set per connection: the VM id comes from the client certificate that
// the route checked, so a handler never trusts an id sent in a message. The certificate issuer is a port: the CA
// (apps/api/src/pki) signs the renewal, and that wiring is not part of this module.

import {
  AgentLogsRpc,
  type AgentRefusal,
  AgentRpc,
  type RenewedCertificate,
} from "@scalia/contracts";
import { Context, Effect, Layer, Ref, Stream } from "effect";
import { contactWhileOpen } from "@/agent/contact";
import { AgentHub, type CursorBehind, type VmRevoked } from "@/agent/hub";
import { linesToStore } from "@/agent/logs-batch";
import { PanelStore, type Store } from "@/rpc/store";

export class CertificateIssuer extends Context.Service<
  CertificateIssuer,
  {
    readonly renew: (
      vmId: string,
      csrPublicKeyPem: string,
    ) => Effect.Effect<RenewedCertificate, AgentRefusal>;
  }
>()("api/CertificateIssuer") {}

// The VM id the client certificate names: the CA issues CN=vm-<id> (apps/api/src/pki/ca.ts). Anything else is refused.
export const vmIdFromSubject = (subject: string | undefined): string | undefined => {
  const match = subject?.match(/(?:^|,\s*)CN=vm-([a-z0-9][a-z0-9-]{0,62})(?:,|$)/);
  return match?.[1];
};

// The stream's own failures, as the wire refusal the agent receives. Each names its cause in words.
export const refusalOf = (error: CursorBehind | VmRevoked): AgentRefusal =>
  error._tag === "VmRevoked"
    ? { _tag: "AgentRefusal", cause: `the certificate of VM ${error.vmId} was revoked` }
    : {
        _tag: "AgentRefusal",
        cause: `events before ${error.acknowledged + 1} were acknowledged; resume from ${error.acknowledged + 1}`,
      };

// Whether the replica is recorded on this VM. A VM can push lines only for its own replicas.
export const replicaOnVm = async (
  store: Store,
  replicaId: string,
  vmId: string,
): Promise<boolean> =>
  (await store.replicas.list()).some(
    (replica) => replica.id === replicaId && replica.vmId === vmId,
  );

export const agentHandlers = (vmId: string) =>
  Layer.merge(agentRpcHandlers(vmId), agentLogsHandlers(vmId));

// One connection's log handlers. `taken` is the next line number per replica this connection has stored (logs-batch.ts).
const agentLogsHandlers = (vmId: string) =>
  AgentLogsRpc.toLayer(
    Effect.gen(function* () {
      const hub = yield* AgentHub;
      const store = yield* PanelStore;
      const taken = yield* Ref.make(new Map<string, number>());
      return {
        "agent.logs": ({ replicaId, fromSeq, lines, dropped, missed }) =>
          Effect.gen(function* () {
            if (!(yield* Effect.promise(() => replicaOnVm(store, replicaId, vmId))))
              return yield* Effect.fail({
                _tag: "AgentRefusal" as const,
                cause: `replica ${replicaId} is not on VM ${vmId}, so its lines are not accepted`,
              });
            const next = (yield* Ref.get(taken)).get(replicaId);
            // `dropped` and `missed` are absent from an agent before the fields: no loss was reported by it.
            const fresh = linesToStore(next, fromSeq, lines, {
              dropped: dropped ?? 0,
              missed: missed ?? false,
            });
            yield* Ref.update(taken, (map) =>
              new Map(map).set(replicaId, Math.max(next ?? 0, fromSeq + lines.length)),
            );
            if (fresh.length > 0) yield* hub.pushLogs(replicaId, fresh);
          }),
      };
    }),
  );

const agentRpcHandlers = (vmId: string) =>
  AgentRpc.toLayer(
    Effect.gen(function* () {
      const hub = yield* AgentHub;
      const issuer = yield* CertificateIssuer;
      const store = yield* PanelStore;
      return {
        // The open stream is the heartbeat: the VM is recorded while it runs (agent/contact.ts).
        "agent.sync": ({ fromSeq }) =>
          Stream.merge(
            hub.follow(vmId, fromSeq).pipe(Stream.mapError(refusalOf)),
            Stream.drain(contactWhileOpen(store, vmId)),
          ),
        "agent.ack": ({ seq }) => hub.ack(vmId, seq),
        "agent.result": ({ operationId, ok, cause }) =>
          hub
            .complete(
              vmId,
              operationId,
              ok
                ? { ok: true }
                : { ok: false, cause: cause ?? "the agent reported a failure without a cause" },
            )
            .pipe(Effect.asVoid),
        "agent.renew": ({ csrPublicKeyPem }) => issuer.renew(vmId, csrPublicKeyPem),
      };
    }),
  );
