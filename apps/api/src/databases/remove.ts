// Removing a managed database (spec database-delete). database.delete records it as "deleting"; this loop takes it from there:
// its VM removes the instance (db.delete), then the row goes with its consumer links and restore jobs, and the VM's firewall is
// applied again without the address. A database never placed on a VM has nothing to remove there. A refusal leaves it
// "deleting" with the cause logged, and the next round sends again (db.delete is safe to repeat). The backups stay in the
// storage (FR-005).
import { Conflict } from "@scalia/contracts";
import { Effect, Schedule } from "effect";
import { makeAgentTransport } from "@/agent/transport";
import { DatabaseRows } from "@/databases/database-rows";
import { applyVmFirewall } from "@/deploy/vm-firewall";

export const removeDatabase = Effect.fnUntraced(function* (
  databaseId: string,
  vmId: string | null,
) {
  const rows = yield* DatabaseRows;
  if (vmId !== null) {
    const send = yield* makeAgentTransport(vmId);
    const reply = yield* send({
      op: "db.delete",
      instance: databaseId,
      confirm: "delete-database",
    });
    if (!reply.ok)
      return yield* Effect.fail(
        new Conflict({
          cause: `db.delete was refused by VM ${vmId}: ${reply.cause}`,
          fix: "Read the refusal in the journal of scalia-agent-exec.service on the VM; the panel sends it again",
        }),
      );
  }
  yield* rows.remove(databaseId);
  if (vmId === null) return;
  // The row is gone either way; a refused apply leaves the old ruleset, which still names a now unused address.
  yield* applyVmFirewall(vmId).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        `the firewall of VM ${vmId} was not applied after database ${databaseId} was removed: ${error.cause}`,
      ),
    ),
  );
});

// The removal loop, forked at start next to the provisioning loop.
export const runDatabaseRemoval = (every = Schedule.spaced("15 seconds")) =>
  Effect.gen(function* () {
    const rows = yield* DatabaseRows;
    for (const { id, vmId } of yield* rows.deleting)
      yield* removeDatabase(id, vmId).pipe(
        Effect.catch((failure) =>
          Effect.logWarning(
            `database ${id} is still deleting: ${failure.cause}. Fix: ${failure.fix}`,
          ),
        ),
      );
  }).pipe(Effect.repeat(every), Effect.asVoid);
