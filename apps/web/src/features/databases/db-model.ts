import type { BackupSchedule, DatabaseSummary, RecoveryWindow } from "@scalia/contracts";
import type { UiError } from "@/rpc/errors";

export type DbRow = typeof DatabaseSummary.Type;
export type BackupFrequency = (typeof BackupSchedule.Type)["fullEvery"];
export type RecoveryPoints = typeof RecoveryWindow.Type;

// What the drawer reads from database.recoveryWindow.
export type RecoveryState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly error: UiError }
  | { readonly kind: "ok"; readonly window: RecoveryPoints };

// FR-027: the full copy comes 6 h, 12 h, daily or weekly. The recovery point target is 5 min (RPO, FR-051).
export const FREQUENCIES: ReadonlyArray<{ value: BackupFrequency; label: string }> = [
  { value: "6h", label: "6 h" },
  { value: "12h", label: "12 h" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
];
export const FREQUENCY_VALUES: ReadonlyArray<BackupFrequency> = FREQUENCIES.map((f) => f.value);

export const RPO_SECONDS = 5 * 60;
export const DEFAULT_BACKUP = { fullEvery: "daily", expireAfterDays: 14 } as const;

// FR-027: expiry is 1 to 365 days. The presets are the common choices; "Custom" takes any value in range.
export const EXPIRY_PRESETS = [7, 14, 30] as const;

export const expiryError = (text: string): string | undefined => {
  const days = Number(text);
  return Number.isInteger(days) && days >= 1 && days <= 365
    ? undefined
    : "Enter a number of days from 1 to 365.";
};

export const formatPoint = (iso: string | null): string =>
  iso === null ? "None yet" : new Date(iso).toLocaleString(undefined, { hour12: false });
