import type { StatusTone } from "@/components";

// C-10: the panel's VM states as product words. "Not answering" is decided by the panel (60 s without contact),
// the screen only shows it.
export const vmStatus = (state: string): { label: string; tone: StatusTone } => {
  switch (state) {
    case "ready":
      return { label: "Online", tone: "success" };
    case "cordoned":
      return { label: "Paused", tone: "muted" };
    case "draining":
      return { label: "Moving services off", tone: "primary" };
    case "maintenance":
      return { label: "Maintenance", tone: "muted" };
    case "unreachable":
      return { label: "Not answering", tone: "danger" };
    case "drift":
      return { label: "Update available", tone: "warning" };
    case "registering":
      return { label: "Registering", tone: "primary" };
    case "decommissioned":
      return { label: "Decommissioned", tone: "muted" };
    default:
      return { label: state, tone: "muted" };
  }
};

// Problems first (DESIGN.md): a server that does not answer or runs an old agent is listed on top.
export const needsAttention = (state: string): boolean =>
  state === "unreachable" || state === "drift";
