import { pairBridgeName } from "@/network/pair-bridge";

// The platform values a replica needs, read from the records (spec 003, FR-006 and FR-008). Pure: a missing value is
// reported by name and never filled. The network is not stored: it is the pair of the service's environment (FR-003).

export const PLATFORM_FIELDS = ["imageRepository", "command", "runUser", "pidsLimit"] as const;
export type PlatformField = (typeof PLATFORM_FIELDS)[number];

export type ServicePlatformRecord = {
  readonly envId?: string;
  readonly command?: ReadonlyArray<string>;
  readonly runUser?: number;
  readonly pidsLimit?: number;
};
export type ReleasePlatformRecord = { readonly imageRepository?: string };

// The values the unit needs (UnitPlatform in deploy/replica-start.ts), with the network already derived.
export type RecordedPlatform = {
  readonly repository: string;
  readonly command: ReadonlyArray<string>;
  readonly network: string;
  readonly uid: number;
  readonly pidsLimit: number;
};

export type PlatformReading =
  | { readonly ok: true; readonly values: RecordedPlatform }
  | {
      readonly ok: false;
      readonly missing: ReadonlyArray<PlatformField>;
      // A service with no environment has no pair, so it cannot be placed. This is not a platform field.
      readonly noEnvironment: boolean;
    };

// A value is missing when it is absent. An empty command counts as missing: the contract never stores one, and this guards
// against an empty list reaching a unit.
export const readPlatform = (
  service: ServicePlatformRecord,
  release: ReleasePlatformRecord,
): PlatformReading => {
  const { imageRepository } = release;
  const { envId, command, runUser, pidsLimit } = service;
  const missing: PlatformField[] = [];
  if (imageRepository === undefined || imageRepository === "") missing.push("imageRepository");
  if (command === undefined || command.length === 0) missing.push("command");
  if (runUser === undefined) missing.push("runUser");
  if (pidsLimit === undefined) missing.push("pidsLimit");
  // The guard repeats the checks above so the types narrow here, without a cast.
  if (
    missing.length > 0 ||
    envId === undefined ||
    imageRepository === undefined ||
    command === undefined ||
    runUser === undefined ||
    pidsLimit === undefined
  ) {
    return { ok: false, missing, noEnvironment: envId === undefined };
  }
  return {
    ok: true,
    values: {
      repository: imageRepository,
      command,
      network: pairBridgeName(envId),
      uid: runUser,
      pidsLimit,
    },
  };
};
