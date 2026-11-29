// The VM lifecycle's operations (T074) and the boot report the agent sends the panel (T073). The three operations are
// members of AgentOperation (agent-operations.ts), where they are defined once; they are re-exported here so the panel's
// imports keep working. The boot report is not an operation: it is the body of POST /agent/boot-report.
import { Schema } from "effect";
import { Capabilities, OS_DIGEST } from "./agent";

export {
  DiskWipeOperation,
  ReplicaStartOperation,
  ReplicaStopOperation,
  VmOperation,
} from "./agent-operations";

const DigestRef = Schema.String.check(Schema.isPattern(OS_DIGEST));

// The boot report the agent sends at boot and after each patch wave (FR-061, FR-064). Only these fields cross the wire.
export const AgentBootReport = Schema.Struct({ osDigest: DigestRef, ...Capabilities.fields });
export type AgentBootReport = typeof AgentBootReport.Type;

export const AGENT_BOOT_REPORT_PATH = "/agent/boot-report" as const;

// The panel's answer to a boot report: the state the VM is in after the digest check.
export const AgentBootReportResponse = Schema.Struct({ state: Schema.String });
export type AgentBootReportResponse = typeof AgentBootReportResponse.Type;
