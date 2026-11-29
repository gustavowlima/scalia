import { ValidationError } from "@scalia/contracts";
import type { AuditFields, DrainContext } from "evlog";
import { signed } from "evlog";
import { tenantOf } from "@/audit/tenant";

// Read side of the audit trail (T086). Pure: the caller supplies the records in chain order.

export const AUDIT_QUERY_DEFAULT_LIMIT = 100;
export const AUDIT_QUERY_MAX_LIMIT = 500;

export type AuditRecord = DrainContext;

export type AuditFilters = {
  // The organization the records belong to. A record with no organization never matches a filter that names one.
  readonly orgId?: string;
  readonly action?: string;
  // Matches actor.id, the stable id of the user, token or system that acted.
  readonly actor?: string;
  // ISO 8601 instants, both bounds inclusive, compared against event.timestamp.
  readonly from?: string;
  readonly to?: string;
  // Compared with the outcome each record carries (for example "success" or "denied").
  readonly outcome?: string;
  // The resource the record names, as "type:id" (the form audit.query returns in target).
  readonly target?: string;
};

export type ChainVerification =
  | { readonly ok: true; readonly checked: number }
  | { readonly ok: false; readonly index: number; readonly cause: string; readonly fix: string };

export type AuditExport = {
  // One JSON event per line, the same bytes the chain hashed (integrity fields included).
  readonly lines: ReadonlyArray<string>;
  // Always computed over the whole input, so a window cannot hide a break outside it.
  readonly verification: ChainVerification;
};

const instantOf = (value: string, field: string): number => {
  const ms = Date.parse(value);
  if (Number.isNaN(ms))
    throw new ValidationError({
      field,
      cause: `"${value}" is not a date`,
      fix: "Send an ISO 8601 instant, for example 2026-11-27T00:00:00Z",
    });
  return ms;
};

const resolveLimit = (limit: number | undefined): number => {
  if (limit === undefined) return AUDIT_QUERY_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > AUDIT_QUERY_MAX_LIMIT)
    throw new ValidationError({
      field: "limit",
      cause: `limit ${limit} is outside 1 to ${AUDIT_QUERY_MAX_LIMIT}`,
      fix: `Send a limit from 1 to ${AUDIT_QUERY_MAX_LIMIT}, and page with the from and to filters`,
    });
  return limit;
};

const targetOf = (audit: AuditFields): string | undefined =>
  audit.target === undefined ? undefined : `${audit.target.type}:${audit.target.id}`;

const actorOf = (audit: AuditFields): string => `${audit.actor.type}:${audit.actor.id}`;

// Compiles the filters once so the per-record check does no parsing.
const matcherFor = (filters: AuditFilters): ((record: AuditRecord) => boolean) => {
  const from =
    filters.from === undefined ? Number.NEGATIVE_INFINITY : instantOf(filters.from, "from");
  const to = filters.to === undefined ? Number.POSITIVE_INFINITY : instantOf(filters.to, "to");
  return (record) => {
    const audit = record.event.audit;
    if (!audit) return false;
    const at = Date.parse(record.event.timestamp);
    return (
      (filters.orgId === undefined || tenantOf(record) === filters.orgId) &&
      (filters.action === undefined || audit.action === filters.action) &&
      // The actor as audit.page lists it (type:id), or the bare id the CLI and the export filters send.
      (filters.actor === undefined ||
        audit.actor.id === filters.actor ||
        actorOf(audit) === filters.actor) &&
      (filters.outcome === undefined || audit.outcome === filters.outcome) &&
      (filters.target === undefined || targetOf(audit) === filters.target) &&
      at >= from &&
      at <= to
    );
  };
};

// One organization's records, in chain order. Its chain is its own (installAuditDrain), so the export of this slice verifies alone.
export const recordsOfOrg = (
  records: ReadonlyArray<AuditRecord>,
  orgId: string,
): ReadonlyArray<AuditRecord> => records.filter((record) => tenantOf(record) === orgId);

export const queryAuditTrail = (input: {
  readonly records: ReadonlyArray<AuditRecord>;
  readonly filters?: AuditFilters;
  readonly limit?: number;
}): ReadonlyArray<AuditRecord> => {
  const limit = resolveLimit(input.limit);
  const matches = matcherFor(input.filters ?? {});
  return input.records.filter(matches).slice(0, limit);
};

// One audit record as the contract reads it (AuditEvent). A record without audit fields has no row.
export const toAuditEvent = (record: AuditRecord) => {
  const audit = record.event.audit;
  if (audit === undefined) return [];
  return [
    {
      id: audit.hash ?? "",
      actor: actorOf(audit),
      action: audit.action,
      target: targetOf(audit) ?? "",
      result: audit.outcome,
      at: record.event.timestamp,
    },
  ];
};

// audit.page: one page of matching records. The cursor is the offset of the next page, as text; it is opaque to callers.
export const pageAuditTrail = (input: {
  readonly records: ReadonlyArray<AuditRecord>;
  readonly filters?: AuditFilters;
  readonly cursor?: string;
  readonly limit?: number;
}): { readonly events: ReadonlyArray<AuditRecord>; readonly cursor?: string } => {
  const limit = resolveLimit(input.limit);
  const offset = offsetOf(input.cursor);
  const matched = input.records.filter(matcherFor(input.filters ?? {}));
  const next = offset + limit;
  return {
    events: matched.slice(offset, next),
    ...(next < matched.length ? { cursor: String(next) } : {}),
  };
};

const offsetOf = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0;
  const offset = Number(cursor);
  if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(offset))
    throw new ValidationError({
      field: "cursor",
      cause: `cursor "${cursor}" is not one that audit.page returned`,
      fix: "Send the cursor from the last page, or omit it for the first page",
    });
  return offset;
};

const broken = (index: number, cause: string, fix: string): ChainVerification => ({
  ok: false,
  index,
  cause,
  fix,
});

// evlog exposes no chain verifier, so the link is checked by equality of fields: prevHash of record N
// must equal the hash stored on record N-1. The digest is recomputed by replaying each record through
// evlog's own signed() hash-chain drain, the same code the pipeline runs (audit/pipeline.ts). It is not
// a second implementation of the hash. The replay drops prevHash and hash first, then signed() fills them.
export const verifyChain = async (
  records: ReadonlyArray<AuditRecord>,
): Promise<ChainVerification> => {
  const replay = signed(async () => {}, {
    strategy: "hash-chain",
    state: { load: () => null, save: () => {} },
  });
  let previous: AuditFields | undefined;
  for (const [index, record] of records.entries()) {
    const stored = record.event.audit;
    if (!stored)
      return broken(
        index,
        "record has no audit field",
        "Export only records written by the audit drain",
      );
    if (previous !== undefined && stored.prevHash !== previous.hash)
      return broken(
        index,
        `prevHash "${stored.prevHash ?? "none"}" does not equal the hash of record ${index - 1}`,
        "The trail was edited or records are missing or out of order; restore the export from the source",
      );

    const { prevHash: _prevHash, hash: _hash, ...unsigned } = stored;
    const ctx: DrainContext = { event: { ...record.event, audit: unsigned } };
    await replay(ctx);
    const recomputed = ctx.event.audit;
    if (recomputed?.hash === undefined)
      return broken(
        index,
        "evlog produced no digest for this record",
        "Check the evlog version and the runtime's Web Crypto support",
      );
    if (recomputed.hash !== stored.hash)
      return broken(
        index,
        `hash "${stored.hash ?? "none"}" does not match the recomputed digest "${recomputed.hash}"`,
        "The record's content was changed after it was written; treat the trail from this index on as untrusted",
      );
    if (recomputed.prevHash !== stored.prevHash)
      return broken(
        index,
        `prevHash "${stored.prevHash ?? "none"}" is not the chain head before this record`,
        "The first record must have no prevHash; restore the export from the source",
      );
    previous = stored;
  }
  return { ok: true, checked: records.length };
};

export const exportAuditTrail = async (
  records: ReadonlyArray<AuditRecord>,
  range: { readonly from: string; readonly to: string },
): Promise<AuditExport> => {
  const from = instantOf(range.from, "from");
  const to = instantOf(range.to, "to");
  if (to < from)
    throw new ValidationError({
      field: "to",
      cause: `range ends at ${range.to}, before it starts at ${range.from}`,
      fix: "Send a to date later than from",
    });
  const lines = records
    .filter((record) => {
      const at = Date.parse(record.event.timestamp);
      return record.event.audit !== undefined && at >= from && at <= to;
    })
    .map((record) => JSON.stringify(record.event));
  return { lines, verification: await verifyChain(records) };
};
