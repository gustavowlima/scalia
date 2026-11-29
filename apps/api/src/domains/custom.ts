// Custom domain rules (T082): host validation and the TXT proof of ownership, then the domain.add/verify/remove programs.
import { Conflict, domainTxtName, NotFound, ValidationError } from "@scalia/contracts";
import type { DeliverableSecret } from "@scalia/delivery";
import { canTransition, DomainStatus } from "@scalia/domain";
import { Context, Effect, Schema } from "effect";
import type { Sealed } from "@/crypto/envelope";

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

export type TxtRecord = { readonly name: string; readonly value: string };

const MAX_HOST = 253;
// RFC 1123 label: 1 to 63 letters, digits or hyphens, not starting or ending with a hyphen.
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const refuse = (cause: string, fix: string) => ({ ok: false as const, cause, fix });

// Accepts a fully qualified domain name only. Returns the lowercased host, since DNS names are case-insensitive.
export const validateCustomHost = (input: string): Result<string> => {
  const host = input.toLowerCase();
  if (host.length > MAX_HOST)
    return refuse(
      `host is ${host.length} characters, the limit is ${MAX_HOST}`,
      "Use a shorter host name",
    );
  if (host.includes("*"))
    return refuse(
      `host "${host}" contains a wildcard`,
      "Register the exact host, for example app.example.com",
    );
  if (host.endsWith("."))
    return refuse(`host "${host}" ends with a trailing dot`, "Remove the trailing dot");
  const labels = host.split(".");
  if (labels.length < 2)
    return refuse(
      `host "${host}" is a single label, not a fully qualified name`,
      "Use a name with a domain, for example app.example.com",
    );
  // A top-level domain is never all digits, so this also rejects IPv4 literals.
  if (/^\d+$/.test(labels.at(-1) ?? ""))
    return refuse(`host "${host}" is an IP address, not a domain name`, "Register a domain name");
  if (!labels.every((label) => LABEL.test(label)))
    return refuse(
      `host "${host}" has a label that is empty, too long, or has characters other than letters, digits and hyphens`,
      "Use 1 to 63 letters, digits or hyphens per label, without a leading or trailing hyphen",
    );
  return { ok: true, value: host };
};

// 32 random bytes (256 bits) as 64 hex characters.
export const newVerificationToken = (): string =>
  crypto.getRandomValues(new Uint8Array(32)).toHex();

// The record the user creates in DNS to prove control of the host.
export const txtRecordFor = (host: string, token: string): TxtRecord => ({
  name: domainTxtName(host),
  value: `scalia-verify=${token}`,
});

// domain.add / verify / remove (T082). The RPC wiring and the database live outside this file: the store and the DNS
// resolver are ports, and the lead binds them to Postgres and to the DNS adapter.
type StatusName = keyof typeof DomainStatus;

export type DomainRow = {
  readonly id: string;
  readonly host: string;
  readonly serviceId: string;
  readonly verificationToken: string;
  readonly status: StatusName;
  readonly verifiedAt: Date | null;
};

// A certificate as the renewal stores it (acme.ts IssuedCertificate): its expiry, the DEK wrapped under the KEK, and the
// items sealed under that DEK. The status is not in it: saveCertificate sets the domain active in the same write.
export type StoredCertificate = {
  readonly notAfter: Date;
  readonly wrappedDek: Sealed;
  readonly items: ReadonlyArray<DeliverableSecret>;
};

// One row per host across the whole platform: a host belongs to one service in one organization.
// insert must fail with Conflict when the unique index on host rejects the row (a concurrent add of the same host).
// setStatus and saveCertificate are the renewal's writes: each is one update of the row, so a half-written renewal
// cannot be left behind. They do not check the transition; the caller checks it with canTransition first.
export type DomainStoreShape = {
  readonly findByHost: (host: string) => Effect.Effect<DomainRow | null>;
  readonly insert: (row: DomainRow) => Effect.Effect<void, Conflict>;
  readonly update: (
    host: string,
    patch: { readonly status: StatusName; readonly verifiedAt: Date },
  ) => Effect.Effect<void>;
  readonly setStatus: (host: string, status: StatusName) => Effect.Effect<void>;
  readonly saveCertificate: (host: string, certificate: StoredCertificate) => Effect.Effect<void>;
  readonly remove: (host: string) => Effect.Effect<void>;
};

export class DomainStore extends Context.Service<DomainStore, DomainStoreShape>()(
  "api/domains/DomainStore",
) {}

export class DnsUnavailable extends Schema.TaggedError<DnsUnavailable>()("DnsUnavailable", {
  cause: Schema.String,
  fix: Schema.String,
}) {}

// Returns every TXT record value at a name. Each record's chunks are joined into one string by the adapter, so a
// value longer than 255 bytes still compares whole. An absent name is an empty list, not an error.
export type TxtResolverShape = {
  readonly txt: (name: string) => Effect.Effect<ReadonlyArray<string>, DnsUnavailable>;
};

export class TxtResolver extends Context.Service<TxtResolver, TxtResolverShape>()(
  "api/domains/TxtResolver",
) {}

const findOrFail = (host: string) =>
  Effect.gen(function* () {
    const store = yield* DomainStore;
    const row = yield* store.findByHost(host);
    if (row === null)
      return yield* Effect.fail(
        new NotFound({
          cause: `no custom domain "${host}"`,
          fix: "Add the domain with domain.add first",
        }),
      );
    return row;
  });

// What the RPC layer needs to answer domain.add and domain.verify: the row without its token, plus the TXT record.
export type DomainView = {
  readonly id: string;
  readonly host: string;
  readonly serviceId: string;
  readonly status: StatusName;
  readonly txt: TxtRecord;
};

const viewOf = (row: DomainRow): DomainView => ({
  id: row.id,
  host: row.host,
  serviceId: row.serviceId,
  status: row.status,
  txt: txtRecordFor(row.host, row.verificationToken),
});

export const addCustomDomain = (input: { readonly host: string; readonly serviceId: string }) =>
  Effect.gen(function* () {
    const checked = validateCustomHost(input.host);
    if (!checked.ok)
      return yield* Effect.fail(
        new ValidationError({ field: "host", cause: checked.cause, fix: checked.fix }),
      );
    const store = yield* DomainStore;
    if ((yield* store.findByHost(checked.value)) !== null)
      return yield* Effect.fail(
        new Conflict({
          cause: `host "${checked.value}" already belongs to a domain`,
          fix: "A host is registered once on the platform. Remove it from its current service or choose another host",
        }),
      );
    const row: DomainRow = {
      id: crypto.randomUUID(),
      host: checked.value,
      serviceId: input.serviceId,
      verificationToken: newVerificationToken(),
      status: "pending_verification",
      verifiedAt: null,
    };
    yield* store.insert(row);
    return viewOf(row);
  });

// Verification is idempotent: a domain past pending_verification answers with its status and does not look up DNS.
export const verifyCustomDomain = (host: string) =>
  Effect.gen(function* () {
    const row = yield* findOrFail(host);
    if (row.status !== "pending_verification") return viewOf(row);
    const dns = yield* TxtResolver;
    const record = txtRecordFor(row.host, row.verificationToken);
    const values = yield* dns.txt(record.name);
    if (!values.includes(record.value))
      return yield* Effect.fail(
        new Conflict({
          cause: `no TXT record with value "${record.value}" at ${record.name}`,
          fix: "Create the TXT record with that name and value, wait for DNS to propagate, then verify again",
        }),
      );
    if (!canTransition(DomainStatus, row.status, "verified"))
      return yield* Effect.fail(
        new Conflict({
          cause: `domain "${row.host}" cannot move from ${row.status} to verified`,
          fix: "Check the domain status with domain.get",
        }),
      );
    const verifiedAt = new Date();
    const store = yield* DomainStore;
    yield* store.update(row.host, { status: "verified", verifiedAt });
    return viewOf({ ...row, status: "verified", verifiedAt });
  });

export const removeCustomDomain = (host: string) =>
  Effect.gen(function* () {
    const row = yield* findOrFail(host);
    const store = yield* DomainStore;
    yield* store.remove(row.host);
    return { host: row.host };
  });
