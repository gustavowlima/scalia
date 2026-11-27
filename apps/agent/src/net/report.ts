// Boot report body the agent sends at boot and after each patch wave (T073, FR-061, FR-064).
// Pure: only the listed fields are copied, so no secret or host path can leak into the report.

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

export type Capabilities = {
  readonly kvm: boolean;
  readonly vtpm: boolean;
  readonly cpus: number;
  readonly memoryMb: number;
  readonly diskMb: number;
};

export type BootReport = {
  readonly osDigest: string;
  readonly capabilities: Capabilities;
};

// Lowercase only: the API compares digests as strings, so "ABC" and "abc" would look like drift.
const OS_DIGEST = /^sha256:[0-9a-f]{64}$/;

const isCount = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

export const buildBootReport = ({
  osDigest,
  capabilities,
}: {
  readonly osDigest: string;
  readonly capabilities: Capabilities;
}): Result<BootReport> => {
  if (!OS_DIGEST.test(osDigest))
    return {
      ok: false,
      cause: "osDigest is not 'sha256:' followed by 64 lowercase hex characters",
      fix: "Read the digest of the booted OS image and pass it as sha256:<64 lowercase hex>",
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
  return { ok: true, value: { osDigest, capabilities: { kvm, vtpm, cpus, memoryMb, diskMb } } };
};
