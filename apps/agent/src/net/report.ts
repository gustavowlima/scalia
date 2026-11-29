import { type Capabilities as CapabilitiesSchema, HostOs } from "@scalia/contracts";
import { Schema } from "effect";

// Boot report body the agent sends at boot and after each patch wave (T073, FR-061, FR-064).
// Pure: only the listed fields are copied, so no secret or host path can leak into the report.

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

// The wire shape is defined once in contracts; the agent's boot report and registration use it.
export type Capabilities = typeof CapabilitiesSchema.Type;

export type BootReport = {
  readonly os: HostOs;
  readonly capabilities: Capabilities;
};

const isCount = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

export const buildBootReport = ({
  os,
  capabilities,
}: {
  readonly os: HostOs;
  readonly capabilities: Capabilities;
}): Result<BootReport> => {
  // The host's operating system, for display (spec os-agnostic-hosts): checked against the contract, never compared.
  if (!Schema.is(HostOs)(os))
    return {
      ok: false,
      cause: "the host's operating system (id, version, kernel) is not in the contract's form",
      fix: "Read ID and VERSION_ID from /etc/os-release and the kernel from uname -r",
    };
  const { kvm, vtpm, cpus, memoryMb, diskMb } = capabilities;
  if (typeof kvm !== "boolean" || typeof vtpm !== "boolean")
    return {
      ok: false,
      cause: "kvm and vtpm must be booleans",
      fix: "Probe the host for KVM and vTPM and pass true or false",
    };
  for (const [name, value] of Object.entries({ cpus, memoryMb, diskMb }))
    if (!isCount(value))
      return {
        ok: false,
        cause: `${name} is ${value}, not a non-negative integer`,
        fix: `Read ${name} from the host as a non-negative integer`,
      };
  return { ok: true, value: { os, capabilities: { kvm, vtpm, cpus, memoryMb, diskMb } } };
};
