// The internal DNS data of a VM (T051, ADR-023): the address sets the agent's resolver answers from. A set is keyed
// "<project slug>.<environment name>" and lists every replica of that environment, on any VM (replicas reach each other over
// the mesh), by service name. A VM gets the sets of the environments it hosts a live replica of, and no other: the resolver
// answers only a source inside the set, so a replica never learns the addresses of another project.
import type { AddressRecord } from "@scalia/contracts";

export type AddressRow = {
  readonly vmId: string;
  readonly ip: string;
  // placed or running: running is healthy; a placed replica is listed, not answered.
  readonly status: string;
  readonly serviceName: string;
  readonly envName: string;
  readonly projectSlug: string;
};

const LIVE = new Set(["placed", "running"]);
const keyOf = (row: AddressRow): string => `${row.projectSlug}.${row.envName}`;

// Pure: the sets one VM gets.
export const addressSetsFor = (
  vmId: string,
  rows: ReadonlyArray<AddressRow>,
): Record<string, ReadonlyArray<AddressRecord>> => {
  const live = rows.filter((row) => LIVE.has(row.status));
  const hosted = new Set(live.filter((row) => row.vmId === vmId).map(keyOf));
  const sets: Record<string, Array<AddressRecord>> = {};
  for (const row of live) {
    const key = keyOf(row);
    if (!hosted.has(key)) continue;
    const records = sets[key] ?? [];
    records.push({ service: row.serviceName, ip: row.ip, healthy: row.status === "running" });
    sets[key] = records;
  }
  return sets;
};

// Pure: the VMs that host at least one live replica, each of which gets its sets published.
export const hostingVms = (rows: ReadonlyArray<AddressRow>): ReadonlyArray<string> => [
  ...new Set(rows.filter((row) => LIVE.has(row.status)).map((row) => row.vmId)),
];
