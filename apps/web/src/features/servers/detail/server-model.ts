import type { StatusTone } from "@/components";

export type VmAction =
  | "cordon"
  | "uncordon"
  | "drain"
  | "maintenance"
  | "maintenanceExit"
  | "decommission";

export type Range = "1h" | "24h" | "7d";
export const RANGES: ReadonlyArray<Range> = ["1h", "24h", "7d"];
// The wire names of metrics.query (apps/api metrics-store.ts METRIC_SERIES): disk usage has no series; disk writes do.
export type Series = "cpu" | "memory" | "io_write";

export const RANGE_MS: Record<Range, number> = {
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

// The health sentence (FR-033): what the panel reports, in plain words. The panel decides "not answering".
export const serverHealth = (
  state: string,
): { title: string; sentence: string; tone: StatusTone } => {
  switch (state) {
    case "ready":
      return {
        title: "Running normally",
        sentence: "Accepts new deploys and runs its services.",
        tone: "success",
      };
    case "cordoned":
      return {
        title: "Paused for new deploys",
        sentence: "New deploys go to other servers. Services already here keep running.",
        tone: "muted",
      };
    case "draining":
      return {
        title: "Moving services off",
        sentence: "New work goes elsewhere while the remaining services move.",
        tone: "primary",
      };
    case "maintenance":
      return { title: "In maintenance", sentence: "Nothing new is placed here.", tone: "muted" };
    case "unreachable":
      return {
        title: "Not answering",
        sentence: "No contact for more than 60 s. The panel keeps trying.",
        tone: "danger",
      };
    case "drift":
      return {
        title: "Update available",
        sentence: "The server runs an older agent than the one the panel expects.",
        tone: "warning",
      };
    case "registering":
      return {
        title: "Registering",
        sentence: "It joins once its agent connects with the token.",
        tone: "primary",
      };
    case "decommissioned":
      return {
        title: "Decommissioned",
        sentence: "It no longer connects to the panel.",
        tone: "muted",
      };
    default:
      return { title: state, sentence: "", tone: "muted" };
  }
};

// Which server actions the state allows. The panel still answers the real refusal (with its fix).
export const actionsFor = (state: string) => ({
  pause: state === "ready",
  resume: state === "cordoned",
  drain: state === "ready" || state === "cordoned",
  maintenance: state === "ready" || state === "cordoned",
  leaveMaintenance: state === "maintenance",
  decommission: state === "maintenance" || state === "unreachable",
});

// FR-033, US5 #3: a server with no contact for more than 60 s reads as "not answering", whatever the panel's state says.
// A server that never sent a heartbeat keeps its state (it may still be registering).
export const NOT_ANSWERING_AFTER_MS = 60_000;
export const effectiveState = (
  state: string,
  lastSeenAt: string | null | undefined,
  now: number,
): string => {
  if (state === "registering" || state === "decommissioned" || state === "unreachable")
    return state;
  if (!lastSeenAt) return state;
  return now - Date.parse(lastSeenAt) > NOT_ANSWERING_AFTER_MS ? "unreachable" : state;
};

// The last contact in words for the hero line: "4 s ago", "12 min ago", "3 h ago".
export const agoText = (lastSeenAt: string, now: number): string => {
  const seconds = Math.max(0, Math.round((now - Date.parse(lastSeenAt)) / 1000));
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
};
