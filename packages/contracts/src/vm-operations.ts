// The VM lifecycle's operations (T074) and the boot report the agent sends the panel (T073). The three operations are
// members of AgentOperation (agent-operations.ts), where they are defined once; they are re-exported here so the panel's
// imports keep working. The boot report is not an operation: it is the body of POST /agent/boot-report.
import { Schema } from "effect";
import { Capabilities, HostOs } from "./agent";
import { ReplicaStopOperation } from "./agent-operations";

export {
  DiskWipeOperation,
  ReplicaStartOperation,
  ReplicaStopOperation,
  VmOperation,
} from "./agent-operations";

// The boot report the agent sends at boot and after each patch wave (FR-061, FR-064). Only these fields cross the wire.
// versions and bootedAt (T047) are optional: an agent before them sends the facts only. os is the host's operating system,
// for display (spec os-agnostic-hosts).
export const AgentBootReport = Schema.Struct({
  os: HostOs,
  ...Capabilities.fields,
  versions: Schema.optionalKey(
    Schema.Struct({
      agent: Schema.NullOr(Schema.String),
      edge: Schema.NullOr(Schema.String),
      docker: Schema.NullOr(Schema.String),
    }),
  ),
  bootedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  // The ids of the replicas the host runs (bug orphan-replicas-after-reenroll). The report that finishes a registration lets the
  // panel stop the ones it has no record of on this VM; an agent before the field sends none, and nothing is stopped.
  replicas: Schema.optionalKey(
    Schema.Array(ReplicaStopOperation.fields.replicaId).check(Schema.isMaxLength(500)),
  ),
});
export type AgentBootReport = typeof AgentBootReport.Type;

export const AGENT_BOOT_REPORT_PATH = "/agent/boot-report" as const;

// The panel's answer to a boot report: the state the VM is in after it.
export const AgentBootReportResponse = Schema.Struct({ state: Schema.String });
export type AgentBootReportResponse = typeof AgentBootReportResponse.Type;
