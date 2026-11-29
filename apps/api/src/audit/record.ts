import type { AuditInput } from "evlog";
import { audit } from "evlog";
import type { PanelAuditAction } from "@/audit/actions";

export type AuditActorRef = { readonly type: AuditInput["actor"]["type"]; readonly id: string };
export type AuditTargetRef = { readonly type: string; readonly id: string };
// orgId is the organization the record belongs to, taken from the authorization ancestry. Omitted or "" when it cannot be
// resolved: such a record is kept, but no organization-scoped query returns it.
export type AuditSubject = {
  readonly actor: AuditActorRef;
  readonly target: AuditTargetRef;
  readonly orgId?: string;
};

export class AuditRefusedError extends Error {
  readonly field: string;
  readonly fix: string;

  constructor(field: string, rule: string) {
    super(`audit field "${field}" was refused: it looks like a credential (${rule})`, {
      cause: rule,
    });
    this.name = "AuditRefusedError";
    this.field = field;
    this.fix =
      "pass the resource id (for example the token's database id), never the credential value";
  }
}

// ponytail: heuristic. Catches "Bearer " prefixes and unbroken runs of 40+ token characters. Short or structured secrets pass; the real guard is that the panel never hands credential material to this helper. Hashing was rejected: it still writes a derivative of the secret and would make ids unreadable in the trail.
const SECRET_SHAPED: ReadonlyArray<{ readonly pattern: RegExp; readonly rule: string }> = [
  { pattern: /Bearer\s/i, rule: "bearer prefix" },
  { pattern: /[A-Za-z0-9_-]{40,}/, rule: "40+ character token run" },
];

const assertNoSecret = (field: string, value: string): void => {
  for (const { pattern, rule } of SECRET_SHAPED) {
    if (pattern.test(value)) throw new AuditRefusedError(field, rule);
  }
};

const emit = (
  action: PanelAuditAction,
  subject: AuditSubject,
  outcome: "success" | "denied",
  reason?: string,
): void => {
  assertNoSecret("actor.id", subject.actor.id);
  assertNoSecret("target.type", subject.target.type);
  assertNoSecret("target.id", subject.target.id);
  const orgId = subject.orgId ?? "";
  if (orgId !== "") assertNoSecret("orgId", orgId);
  if (reason !== undefined) assertNoSecret("reason", reason);
  audit(
    action({
      actor: subject.actor,
      // The organization rides on the target as tenantId (audit/tenant.ts), so the chain can be split per organization.
      target: orgId === "" ? subject.target : { ...subject.target, tenantId: orgId },
      outcome,
      ...(reason === undefined ? {} : { reason }),
    }),
  );
};

// detail is optional and written as the event's reason on a success (spec 003: the field and the values of a change). It
// goes through the same secret-shape check as any reason, so it must never carry a credential.
export const recordSuccess = (
  action: PanelAuditAction,
  subject: AuditSubject,
  detail?: string,
): void => emit(action, subject, "success", detail);

// A denial always carries a reason, so the trail says why access was refused.
export const recordDenial = (
  action: PanelAuditAction,
  subject: AuditSubject,
  reason: string,
): void => emit(action, subject, "denied", reason);
