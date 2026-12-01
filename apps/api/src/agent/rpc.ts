// The panel's handlers for AgentRpc (T028). One set per connection: the VM id comes from the client certificate that
// the route checked, so a handler never trusts an id sent in a message. The certificate issuer is a port: the CA
// (apps/api/src/pki) signs the renewal, and that wiring is not part of this module.

import {
  AgentBackupFactsRpc,
  AgentLogsRpc,
  AgentMetricsRpc,
  type AgentRefusal,
  AgentRpc,
  type RenewedCertificate,
} from "@scalia/contracts";
import { Clock, Context, Effect, Layer, Ref, Stream } from "effect";
import { contactWhileOpen } from "@/agent/contact";
import { AgentHub, type CursorBehind, type VmRevoked } from "@/agent/hub";
import { linesToStore } from "@/agent/logs-batch";
import { BackupFactsRows } from "@/databases/backup-facts-rows";
import { MetricsStore } from "@/observability/metrics-store";
import { guardDefects } from "@/rpc/defects";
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
  Layer.mergeAll(agentRpcHandlers(vmId), agentLogsHandlers(vmId), agentMetricsHandlers(vmId));

// One connection's metrics handler (ADR-034, T079). A batch with a replica that is not on this VM is refused whole, so a VM
// never writes another VM's series. A store that does not answer loses the batch with a warning: the agent's next round
// carries the cumulative counters again, so a refusal here would only make the agent reconnect.
const agentMetricsHandlers = (vmId: string) =>
  AgentMetricsRpc.toLayer(
    Effect.gen(function* () {
      const store = yield* PanelStore;
      const metrics = yield* MetricsStore;
      return guardDefects({
        "agent.metrics": ({ samples }) =>
          Effect.gen(function* () {
            const onVm = new Set(
              (yield* Effect.promise(() => store.replicas.list()))
                .filter((replica) => replica.vmId === vmId)
                .map((replica) => replica.id),
            );
            const foreign = samples.find((sample) => !onVm.has(sample.replicaId));
            if (foreign !== undefined)
              return yield* Effect.fail({
                _tag: "AgentRefusal" as const,
                cause: `replica ${foreign.replicaId} is not on VM ${vmId}, so its metrics are not accepted`,
              });
            yield* metrics
              .write(vmId, samples)
              .pipe(
                Effect.catch((error) =>
                  Effect.logWarning(
                    `metrics of VM ${vmId} were not stored: ${error.cause}. Fix: ${error.fix}`,
                  ),
                ),
              );
          }),
      });
    }),
  );

// One connection's backup facts handler (spec 005-database-backup-reliability, FR-007, FR-009, FR-010). A report is stored with the VM's
// id and the panel's own clock, and only when the database is on this VM (BackupFactsRows.record checks it in the statement). A report
// for another VM's database, or one the panel does not know, is refused with its cause and fix, and nothing is stored for it; the
// reports of the same call that belong to the VM are stored anyway, so one stale database on a VM never hides the healthy ones. It is a
// group of its own, joined in the route, so a handler set that predates it needs no BackupFactsRows.
export const agentBackupFactsHandlers = (vmId: string) =>
  AgentBackupFactsRpc.toLayer(
    Effect.gen(function* () {
      const rows = yield* BackupFactsRows;
      return guardDefects({
        "agent.backupFacts": ({ facts }) =>
          Effect.gen(function* () {
            const now = new Date(yield* Clock.currentTimeMillis);
            const refused: Array<string> = [];
            for (const report of facts)
              if (!(yield* rows.record(vmId, report, now))) refused.push(report.databaseId);
            if (refused.length > 0)
              return yield* Effect.fail({
                _tag: "AgentRefusal" as const,
                cause: `database ${refused.join(", ")} is not on VM ${vmId}, so its backup facts are not accepted. Fix: report only the databases the panel placed on this VM, and delete the leftovers of any other`,
              });
          }),
      });
    }),
  );

// One connection's log handlers. `taken` is the next line number per replica this connection has stored (logs-batch.ts).
const agentLogsHandlers = (vmId: string) =>
  AgentLogsRpc.toLayer(
    Effect.gen(function* () {
      const hub = yield* AgentHub;
      const store = yield* PanelStore;
      const taken = yield* Ref.make(new Map<string, number>());
      return guardDefects({
        "agent.logs": ({ replicaId, fromSeq, lines, dropped, missed, session }) =>
          Effect.gen(function* () {
            if (!(yield* Effect.promise(() => replicaOnVm(store, replicaId, vmId))))
              return yield* Effect.fail({
                _tag: "AgentRefusal" as const,
                cause: `replica ${replicaId} is not on VM ${vmId}, so its lines are not accepted`,
              });
            // With a session the panel remembers across connections; without one (an older agent) only this connection counts.
            const next =
              session === undefined
                ? (yield* Ref.get(taken)).get(replicaId)
                : yield* hub.takenLogs(replicaId, session);
            // `dropped` and `missed` are absent from an agent before the fields: no loss was reported by it.
            const fresh = linesToStore(next, fromSeq, lines, {
              dropped: dropped ?? 0,
              missed: missed ?? false,
            });
            const upTo = Math.max(next ?? 0, fromSeq + lines.length);
            if (session === undefined)
              yield* Ref.update(taken, (map) => new Map(map).set(replicaId, upTo));
            else yield* hub.markLogsTaken(replicaId, session, upTo);
            if (fresh.length > 0) yield* hub.pushLogs(replicaId, fresh);
          }),
      });
    }),
  );

const agentRpcHandlers = (vmId: string) =>
  AgentRpc.toLayer(
    Effect.gen(function* () {
      const hub = yield* AgentHub;
      const issuer = yield* CertificateIssuer;
      const store = yield* PanelStore;
      return guardDefects({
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
      });
    }),
  );
