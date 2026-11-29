// The boot report route (T073, FR-061): POST /agent/boot-report. The VM is named by its client certificate, as on
// /agent/sync (the TLS terminator passes the subject). The reported OS digest is compared with the expected one, and the
// VM's state moves by the pure rule in vms/state.ts: ready to drift on a mismatch, drift back to ready on a match. The
// report carries no state of its own, so the panel decides the state from the digest alone.
import {
  AGENT_BOOT_REPORT_PATH,
  AgentBootReport,
  AgentBootReportResponse,
} from "@scalia/contracts";
import { Context, Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { vmIdFromSubject } from "@/agent/rpc";
import { applyMesh } from "@/network/mesh";
import { PanelStore } from "@/rpc/store";
import { applyOsDigestReport } from "@/vms/state";

// The digest a VM is expected to boot. Registration records the digest the VM reported (record); the boot report reads it
// back (digestOf). The Postgres adapter is agent/expected-os-digest.ts. The default records nothing and answers null, so
// a report classifies as unknown and moves no state (tests and the in-memory mode take this default).
export class ExpectedOsDigest extends Context.Service<
  ExpectedOsDigest,
  {
    readonly digestOf: (vmId: string) => Effect.Effect<string | null>;
    readonly record: (vmId: string, digest: string) => Effect.Effect<void>;
  }
>()("api/agent/ExpectedOsDigest") {}

export const unrecordedOsDigest = Layer.succeed(ExpectedOsDigest, {
  digestOf: () => Effect.succeed(null),
  record: () => Effect.void,
});

const refused = (status: number, cause: string, fix: string) =>
  HttpServerResponse.jsonUnsafe({ cause, fix }, { status });

const bootReport = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const vmId = vmIdFromSubject(request.headers["x-client-cert-subject"]);
  if (vmId === undefined) return HttpServerResponse.empty({ status: 401 });
  const parsed = yield* HttpServerRequest.schemaBodyJson(AgentBootReport).pipe(Effect.option);
  if (Option.isNone(parsed))
    return refused(
      400,
      "the boot report does not match the boot report contract",
      "Send osDigest, kvm, vtpm, cpus, memoryMb and diskMb as JSON",
    );
  const store = yield* PanelStore;
  const expected = yield* ExpectedOsDigest;
  const vm = yield* Effect.promise(() => store.vms.get(vmId));
  if (vm === undefined)
    return refused(404, `no VM with id ${vmId}`, "Register the VM with a registration token first");
  const expectedDigest = yield* expected.digestOf(vmId);
  const next = applyOsDigestReport({
    current: vm.state,
    reportedDigest: parsed.value.osDigest,
    expectedDigest,
  });
  if (!next.ok) return refused(409, next.cause, next.fix);
  // The report is contact too: the VM's lastSeenAt is written with its state, in one write (agent/contact.ts).
  // The facts are recorded with the state, in the same write: the scheduler places replicas by what the last report said.
  const { kvm, vtpm, cpus, memoryMb, diskMb } = parsed.value;
  yield* Effect.promise(() =>
    store.vms.put({
      ...vm,
      state: next.value,
      lastSeenAt: new Date().toISOString(),
      capabilities: { kvm, vtpm, cpus, memoryMb, diskMb },
      // T047: the versions and boot time an agent that sends them reports; an older agent's report keeps the stored ones.
      ...(parsed.value.versions === undefined ? {} : { versions: parsed.value.versions }),
      ...(parsed.value.bootedAt === undefined ? {} : { bootedAt: parsed.value.bootedAt }),
    }),
  );
  // spec wireguard-mesh (FR-002): every VM of the organization gets its peers again, this one included. In the background: the
  // agent's answer to its report does not wait for the other VMs.
  yield* applyMesh(store, vm.orgId).pipe(Effect.forkDetach);
  return yield* HttpServerResponse.schemaJson(AgentBootReportResponse)(
    { state: next.value },
    { status: 200 },
  );
});

export const agentBootReportRoute = HttpRouter.add("POST", AGENT_BOOT_REPORT_PATH, bootReport);
