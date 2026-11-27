import { Schema } from "effect";

// Resource classes. The names are the project owner's decision.
// The sizes of nano to large are PROPOSALS from the project, not measured limits. Change them in PROPOSED_LIMITS only.
// custom is sized by the caller, within the bounds in CUSTOM_BOUNDS.
export const RESOURCE_CLASS_NAMES = [
  "nano",
  "micro",
  "small",
  "medium",
  "large",
  "custom",
] as const;

export const ResourceClassName = Schema.Literals(RESOURCE_CLASS_NAMES);
export type ResourceClassName = typeof ResourceClassName.Type;

// PROPOSAL: service.create uses "small" when the request omits resourceClass.
export const DEFAULT_RESOURCE_CLASS: ResourceClassName = "small";

export type Limits = { readonly cpuMillicores: number; readonly memoryMb: number };

// Sizes follow the Openship tier table (packages/core/src/resources.ts), which sets the platform
// floors: at least 0.25 vCPU and 128 MiB per service. nano is the smallest allowed size; large is
// Openship's top tier (4 vCPU / 8192 MiB). Not yet validated by measurement on our VMs.
const PROPOSED_LIMITS: Record<Exclude<ResourceClassName, "custom">, Limits> = {
  nano: { cpuMillicores: 250, memoryMb: 128 },
  micro: { cpuMillicores: 250, memoryMb: 256 },
  small: { cpuMillicores: 500, memoryMb: 512 },
  medium: { cpuMillicores: 1000, memoryMb: 1024 },
  large: { cpuMillicores: 4000, memoryMb: 8192 },
};

export const CUSTOM_BOUNDS = {
  cpuMillicores: { minimum: 100, maximum: 4000 },
  memoryMb: { minimum: 128, maximum: 8192 },
} as const;

// A refusal names the field, with cause and fix (FR-072).
export class ResourceClassRefused extends Schema.TaggedError<ResourceClassRefused>()(
  "ResourceClassRefused",
  {
    field: Schema.String,
    cause: Schema.String,
    fix: Schema.String,
  },
) {}

export type ClassLimitsOutcome =
  | { readonly ok: true; readonly value: Limits }
  | { readonly ok: false; readonly error: ResourceClassRefused };

const boundedError = (
  field: keyof typeof CUSTOM_BOUNDS,
  value: number,
): ResourceClassRefused | null => {
  const { minimum, maximum } = CUSTOM_BOUNDS[field];
  if (Number.isInteger(value) && value >= minimum && value <= maximum) return null;
  return new ResourceClassRefused({
    field,
    cause: `${field} ${value} must be a whole number from ${minimum} to ${maximum}`,
    fix: `Set ${field} between ${minimum} and ${maximum}, or use a named resource class`,
  });
};

// Named classes return the proposed table. custom returns the caller's numbers after the bounds check.
export const classLimits = (name: ResourceClassName, custom?: Limits): ClassLimitsOutcome => {
  if (name !== "custom") return { ok: true, value: PROPOSED_LIMITS[name] };
  if (custom === undefined) {
    return {
      ok: false,
      error: new ResourceClassRefused({
        field: "resourceClass",
        cause: 'class "custom" needs cpuMillicores and memoryMb',
        fix: "Send cpuMillicores and memoryMb, or pick a named resource class",
      }),
    };
  }
  const cpu = boundedError("cpuMillicores", custom.cpuMillicores);
  if (cpu) return { ok: false, error: cpu };
  const memory = boundedError("memoryMb", custom.memoryMb);
  if (memory) return { ok: false, error: memory };
  return { ok: true, value: { cpuMillicores: custom.cpuMillicores, memoryMb: custom.memoryMb } };
};
