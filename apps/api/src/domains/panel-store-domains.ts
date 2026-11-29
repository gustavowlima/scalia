// DomainStore over the panel store's domain records. The in-memory mode and the tests use it; the Postgres adapter
// (domains/pg-domain-store.ts) writes the same domain table, so both modes read and write the same rows.

import { DomainStatus } from "@scalia/domain";
import { Effect, Layer } from "effect";
import { type DomainRow, DomainStore, type DomainStoreShape, txtRecordFor } from "@/domains/custom";
import type { DomainRecord, Store } from "@/rpc/store";

type StatusName = keyof typeof DomainStatus;

// A status string from the record. Only custom.ts writes statuses, so anything else is a corrupted record: a defect.
const statusOf = (value: string): StatusName => {
  if (Object.hasOwn(DomainStatus, value)) return value as StatusName;
  throw new Error(`domain record has unknown status "${value}"`);
};

const toRecord = (row: DomainRow): DomainRecord => {
  const txt = txtRecordFor(row.host, row.verificationToken);
  return {
    id: row.id,
    serviceId: row.serviceId,
    host: row.host,
    kind: "custom",
    status: row.status,
    verificationToken: row.verificationToken,
    expectedTxt: `${txt.name} TXT ${txt.value}`,
  };
};

// verifiedAt is not part of the record the panel store keeps; the in-memory mode does not keep it either.
const toRow = (record: DomainRecord): DomainRow => ({
  id: record.id,
  host: record.host,
  serviceId: record.serviceId,
  verificationToken: record.verificationToken,
  status: statusOf(record.status),
  verifiedAt: null,
});

export const panelStoreDomains = (store: Store): DomainStoreShape => ({
  findByHost: (host) =>
    Effect.promise(() => store.domains.byHost(host)).pipe(
      Effect.map((record) => (record === undefined ? null : toRow(record))),
    ),
  insert: (row) => Effect.promise(() => store.domains.insert(toRecord(row))),
  update: (host, patch) =>
    Effect.promise(async () => {
      const record = await store.domains.byHost(host);
      if (record !== undefined) await store.domains.update({ ...record, status: patch.status });
    }),
  setStatus: (host, status) =>
    Effect.promise(async () => {
      const record = await store.domains.byHost(host);
      if (record !== undefined) await store.domains.update({ ...record, status });
    }),
  // The in-memory record keeps the expiry but not the sealed material; the renewal runs against Postgres (index.ts).
  saveCertificate: (host, certificate) =>
    Effect.promise(async () => {
      const record = await store.domains.byHost(host);
      if (record !== undefined)
        await store.domains.update({
          ...record,
          status: "active",
          certExpiresAt: certificate.notAfter.toISOString(),
        });
    }),
  remove: (host) =>
    Effect.promise(async () => {
      const record = await store.domains.byHost(host);
      if (record !== undefined) await store.domains.remove(record.id);
    }),
});

export const PanelStoreDomainStoreLive = (store: Store) =>
  Layer.succeed(DomainStore, panelStoreDomains(store));
