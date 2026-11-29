// The platform values of a service (spec 003): the checks the contract cannot express, the list of changes, and the audit of
// each change (FR-002, FR-009). Range and shape checks are in the contract (packages/contracts/src/panel.ts); this module
// does the whole-value check (the 4096-character total) and the audit detail.
import { ValidationError } from "@scalia/contracts";
import { platformValueSet } from "@/audit/actions";
import { type AuditSubject, recordSuccess } from "@/audit/record";

export const COMMAND_CHARACTER_LIMIT = 4096;

export type PlatformValues = {
  readonly command?: ReadonlyArray<string>;
  readonly runUser?: number;
  readonly pidsLimit?: number;
};

// The command's total length is checked here because the contract checks each argument, not the sum.
export const checkCommandLength = (command: ReadonlyArray<string>): ValidationError | undefined => {
  const total = command.reduce((sum, argument) => sum + argument.length, 0);
  if (total <= COMMAND_CHARACTER_LIMIT) return undefined;
  return new ValidationError({
    field: "command",
    cause: `command has ${total} characters in total, the limit is ${COMMAND_CHARACTER_LIMIT}`,
    fix: "Shorten the arguments, or move the configuration into the image, then record the command again",
  });
};

export type PlatformChange = {
  readonly field: "command" | "runUser" | "pidsLimit";
  // The text the audit trail stores for this change. It carries the value for the two numbers only: an argv can hold a
  // credential, and the audit refuses secret-shaped text, so the command's value is never written (only that it changed).
  readonly detail: string;
};

const numberOf = (value: number | undefined): string =>
  value === undefined ? "none" : String(value);

// The changes between the recorded values and the new ones. A value that is given and equal to the recorded one is not a
// change; an absent value is not a change either (the update does not clear it).
export const platformChanges = (
  previous: PlatformValues,
  next: PlatformValues,
): PlatformChange[] => {
  const changes: PlatformChange[] = [];
  if (
    next.command !== undefined &&
    JSON.stringify(next.command) !== JSON.stringify(previous.command ?? null)
  ) {
    changes.push({ field: "command", detail: `field=command changed (value not recorded)` });
  }
  if (next.runUser !== undefined && next.runUser !== previous.runUser) {
    changes.push({
      field: "runUser",
      detail: `field=runUser from=${numberOf(previous.runUser)} to=${next.runUser}`,
    });
  }
  if (next.pidsLimit !== undefined && next.pidsLimit !== previous.pidsLimit) {
    changes.push({
      field: "pidsLimit",
      detail: `field=pidsLimit from=${numberOf(previous.pidsLimit)} to=${next.pidsLimit}`,
    });
  }
  return changes;
};

// One event per change (FR-009). The subject is the actor and the service, as for every audited procedure.
export const auditPlatformChanges = (
  subject: AuditSubject,
  changes: ReadonlyArray<PlatformChange>,
): void => {
  for (const change of changes) recordSuccess(platformValueSet, subject, change.detail);
};

// The handler's view of the create request: the refusal of an invalid command, the values to store, and their audit.
// Kept here so handlers.ts only calls these (it is over the file-size limit, AGENTS.md).
export const platformRefusal = (values: PlatformValues): ValidationError | undefined =>
  values.command === undefined ? undefined : checkCommandLength(values.command);

export const platformFieldsOf = (values: PlatformValues) => ({
  ...(values.command === undefined ? {} : { command: values.command }),
  ...(values.runUser === undefined ? {} : { runUser: values.runUser }),
  ...(values.pidsLimit === undefined ? {} : { pidsLimit: values.pidsLimit }),
});

// FR-009: a value that create sets is an audited change from none.
export const auditCreatedPlatform = (subject: AuditSubject, values: PlatformValues): void =>
  auditPlatformChanges(subject, platformChanges({}, values));

// FR-009 for the repository: the event names the field, not the value (the reference is recorded on the release).
export const auditRepositorySet = (subject: AuditSubject): void =>
  recordSuccess(platformValueSet, subject, "field=imageRepository set");
