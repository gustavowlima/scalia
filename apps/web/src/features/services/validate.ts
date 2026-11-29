// Client-side field rules for the service screens. They mirror the contract (PortField, ReplicasField, ImageDigestField)
// and the custom class limits of S06 (data-model). The server stays the authority: its ValidationError is shown too.

export const PORT_MIN = 1;
export const PORT_MAX = 65535;
export const CUSTOM_CPU_MILLI = { min: 100, max: 4000 } as const;
export const CUSTOM_MEMORY_MB = { min: 128, max: 8192 } as const;

const DIGEST = /^sha256:[a-f0-9]{64}$/;

// A whole number between min and max, as typed. Empty, decimal or out of range is refused.
const wholeIn = (raw: string, min: number, max: number): boolean => {
  if (!/^\d+$/.test(raw.trim())) return false;
  const n = Number(raw);
  return n >= min && n <= max;
};

export const portError = (raw: string): string | undefined =>
  wholeIn(raw, PORT_MIN, PORT_MAX) ? undefined : `Use a port from ${PORT_MIN} to ${PORT_MAX}.`;

export const replicasError = (raw: string): string | undefined =>
  /^\d+$/.test(raw.trim()) && Number(raw) >= 1 ? undefined : "Run at least 1 replica.";

// Scalia runs images by digest only (C-03). A tag is refused here, before the request, with the reason.
export const isImageDigest = (value: string): boolean => DIGEST.test(value.trim());

export const customClassErrors = (limits: {
  readonly cpuMillicores: number;
  readonly memoryMb: number;
}): { readonly cpu?: string; readonly memory?: string } => {
  const errors: { cpu?: string; memory?: string } = {};
  if (limits.cpuMillicores < CUSTOM_CPU_MILLI.min || limits.cpuMillicores > CUSTOM_CPU_MILLI.max) {
    errors.cpu = `Use ${CUSTOM_CPU_MILLI.min} to ${CUSTOM_CPU_MILLI.max} m of CPU.`;
  }
  if (limits.memoryMb < CUSTOM_MEMORY_MB.min || limits.memoryMb > CUSTOM_MEMORY_MB.max) {
    errors.memory = `Use ${CUSTOM_MEMORY_MB.min} to ${CUSTOM_MEMORY_MB.max} MiB of memory.`;
  }
  return errors;
};

// Seconds for the health check: a whole number of at least 1.
export const secondsError = (raw: string): string | undefined =>
  /^\d+$/.test(raw.trim()) && Number(raw) >= 1
    ? undefined
    : "Use a whole number of seconds, 1 or more.";
