// VM presence and panel/VM version convergence (T062, FR-064, RNF-14, RNF-32). Pure: the caller
// supplies `now` (epoch ms) and the stored versions.

import type { Result } from "@/vms/drain";

export type Presence = "reachable" | "unreachable" | "unknown";
export type Convergence = "skip" | "apply";

const DEFAULT_SILENCE_LIMIT_MS = 60_000;

// A VM is reachable while its last contact is no older than the silence limit (60 s by default,
// data-model.md Vm.state). lastSeenAt === null means the VM has never made contact.
export const classifyPresence = ({
  lastSeenAt,
  now,
  silenceLimitMs = DEFAULT_SILENCE_LIMIT_MS,
}: {
  readonly lastSeenAt: number | null;
  readonly now: number;
  readonly silenceLimitMs?: number;
}): Presence => {
  if (lastSeenAt === null) return "unknown";
  return now - lastSeenAt <= silenceLimitMs ? "reachable" : "unreachable";
};

const isVersion = (version: number): boolean => Number.isSafeInteger(version) && version >= 0;

// "apply" only when the panel is newer, so each version is applied at most once (RNF-32).
export const decideConvergence = ({
  panelVersion,
  vmVersion,
}: {
  readonly panelVersion: number;
  readonly vmVersion: number;
}): Result<Convergence> => {
  if (!isVersion(panelVersion) || !isVersion(vmVersion))
    return {
      ok: false,
      cause: "a version is not a non-negative integer",
      fix: "Pass the integer version stored by the panel and reported by the VM",
    };
  if (vmVersion > panelVersion)
    return {
      ok: false,
      cause: `VM version ${vmVersion} is ahead of panel version ${panelVersion}`,
      fix: "The VM state is inconsistent: inspect the VM and do not apply anything to it",
    };
  return { ok: true, value: vmVersion === panelVersion ? "skip" : "apply" };
};
