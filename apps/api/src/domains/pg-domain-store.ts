// Postgres DomainStore for custom domains (T082). It is a new file on purpose: rpc/pg-store.ts keeps the Store port of
// the RPC handlers, and this module implements the narrower DomainStore port of domains/custom.ts.
// The host column is unique: a second insert of the same host fails with Postgres code 23505, which is mapped to a
// Conflict here, so a concurrent domain.add of one host gets one winner and one refusal.
import { Conflict } from "@scalia/contracts";
import { DomainStatus } from "@scalia/domain";
import { and, eq, isNotNull, or } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";
import * as schema from "@/db/schema";
import type { DomainRow, StoredCertificate } from "@/domains/custom";
import { DomainStore } from "@/domains/custom";

type StatusName = keyof typeof DomainStatus;

// The SQL layer classifies a unique violation as a SqlError whose reason is tagged UniqueViolation (the Postgres 23505).
// That tag is the canonical signal, so it is checked instead of parsing the driver's error. The driver nests the
// SqlError in an Effect Cause (its reasons, each with an error), so the links are followed, depth-limited.
const NESTED_LINKS = ["cause", "reason", "reasons", "defect", "error"] as const;
const isUniqueViolation = (error: unknown, depth = 0): boolean => {
  if (depth > 8 || typeof error !== "object" || error === null) return false;
  if (Reflect.get(error, "_tag") === "UniqueViolation") return true;
  return NESTED_LINKS.some((link) => {
    const next: unknown = Reflect.get(error, link);
    return Array.isArray(next)
      ? next.some((item) => isUniqueViolation(item, depth + 1))
      : isUniqueViolation(next, depth + 1);
  });
};

// A status string from the table. The table holds only the DomainStatus names (custom.ts writes them), so anything
// else is a corrupted row and is reported as a defect, not guessed at.
const statusOf = (value: string): StatusName => {
  if (Object.hasOwn(DomainStatus, value)) return value as StatusName;
  throw new Error(`domain row has unknown status "${value}"`);
};

const toRow = (row: typeof schema.domain.$inferSelect): DomainRow => ({
  id: row.id,
  host: row.host,
  serviceId: row.serviceId,
  verificationToken: row.verificationToken,
  status: statusOf(row.status),
  verifiedAt: row.verifiedAt ?? null,
});

export const makeDomainStore = (db: Effect.Success<typeof makePanelDrizzle>) => ({
  findByHost: (host: string) =>
    Effect.gen(function* () {
      const rows = yield* db
        .select()
        .from(schema.domain)
        .where(eq(schema.domain.host, host))
        .limit(1);
      const [row] = rows;
      return row === undefined ? null : toRow(row);
    }).pipe(Effect.orDie),

  insert: (row: DomainRow) =>
    db
      .insert(schema.domain)
      .values({
        id: row.id,
        serviceId: row.serviceId,
        host: row.host,
        kind: "custom",
        verificationToken: row.verificationToken,
        status: row.status,
      })
      .pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          isUniqueViolation(error)
            ? Effect.fail(
                new Conflict({
                  cause: `host "${row.host}" already belongs to a domain`,
                  fix: "A host is registered once on the platform. Remove it from its current service or choose another host",
                }),
              )
            : Effect.die(error),
        ),
      ),

  update: (host: string, patch: { readonly status: StatusName; readonly verifiedAt: Date }) =>
    db
      .update(schema.domain)
      .set({ status: patch.status, verifiedAt: patch.verifiedAt, updatedAt: new Date() })
      .where(eq(schema.domain.host, host))
      .pipe(Effect.asVoid, Effect.orDie),

  setStatus: (host: string, status: StatusName) =>
    db
      .update(schema.domain)
      .set({ status, updatedAt: new Date() })
      .where(eq(schema.domain.host, host))
      .pipe(Effect.asVoid, Effect.orDie),

  // The renewal's success: the domain is active, with the new expiry and the sealed certificate, in one update.
  saveCertificate: (host: string, certificate: StoredCertificate) =>
    db
      .update(schema.domain)
      .set({
        status: "active",
        certExpiresAt: certificate.notAfter,
        certWrappedDek: certificate.wrappedDek,
        certItems: certificate.items,
        updatedAt: new Date(),
      })
      .where(eq(schema.domain.host, host))
      .pipe(Effect.asVoid, Effect.orDie),

  remove: (host: string) =>
    db.delete(schema.domain).where(eq(schema.domain.host, host)).pipe(Effect.asVoid, Effect.orDie),
});

// The DomainStore layer. The connection comes from the panel database URL (db/client.ts), read when the layer builds.
export const PgDomainStoreLive = Layer.effect(
  DomainStore,
  Effect.map(makePanelDrizzle, (db) => makeDomainStore(db)),
).pipe(Layer.provide(PanelDbLive));

// The custom domains the renewal job works on: those with a certificate (its expiry is checked), and verified domains that do
// not have one yet (their first issuance, with a null expiry). Cross-organization on purpose: the renewal job is
// a system job that renews every certificate on the panel, so it is not scoped by organization (planHttp01Challenge has
// no organization input, and nothing in the RPC layer reaches it today).
export const issuedCertificates = (db: Effect.Success<typeof makePanelDrizzle>) =>
  db
    .select({
      id: schema.domain.id,
      hostname: schema.domain.host,
      expiresAt: schema.domain.certExpiresAt,
    })
    .from(schema.domain)
    .where(
      and(
        eq(schema.domain.kind, "custom"),
        or(isNotNull(schema.domain.certExpiresAt), eq(schema.domain.status, "verified")),
      ),
    )
    .pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          id: row.id,
          hostname: row.hostname,
          expiresAt: row.expiresAt ?? null,
        })),
      ),
      Effect.orDie,
    );
