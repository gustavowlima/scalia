// The boot report route (T073, FR-061): POST /agent/boot-report. The VM is named by its client certificate, as on
// /agent/sync (the TLS terminator passes the subject). The report is contact and facts: the host's capacity, versions, boot time
// and operating system (shown, never compared: spec os-agnostic-hosts). Its only state change finishes a registration
// (vms/state.ts bootReportState).
import {
  AGENT_BOOT_REPORT_PATH,
  AgentBootReport,
  AgentBootReportResponse,
} from "@scalia/contracts";
import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { vmIdFromSubject } from "@/agent/rpc";
import { applyMesh } from "@/network/mesh";
import { PanelStore } from "@/rpc/store";
import { bootReportState } from "@/vms/state";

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
      "Send os, kvm, vtpm, cpus, memoryMb and diskMb as JSON",
    );
  const store = yield* PanelStore;
  const vm = yield* Effect.promise(() => store.vms.get(vmId));
  if (vm === undefined)
    return refused(404, `no VM with id ${vmId}`, "Register the VM with a registration token first");
  const next = bootReportState(vm.state);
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
      os: parsed.value.os,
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
