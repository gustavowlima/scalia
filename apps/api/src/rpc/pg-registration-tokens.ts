// The registration tokens of the Postgres store (split out of pg-store.ts, which is over the file-size limit). Only the SHA-256
// hash is written (vms/registration.ts); the plain token never reaches the database. A token bound to a VM re-enrolls it
// (spec vm-reenroll).

import type { Effect } from "effect";
import type { makePanelDrizzle } from "@/db/client";
import * as schema from "@/db/schema";
import type { Store } from "@/rpc/store";
import { VM_ROLES, type VmRole } from "@/vms/registration";

type Db = Effect.Success<typeof makePanelDrizzle>;
type Run = <A>(use: (db: Db) => Effect.Effect<A, unknown>) => Promise<A>;

const isVmRole = (role: string): role is VmRole =>
  (VM_ROLES as ReadonlyArray<string>).includes(role);

export const registrationTokensOf = (run: Run): Store["registrationTokens"] => ({
  insert: async (record) => {
    await run((db) =>
      db.insert(schema.registrationToken).values({
        orgId: record.orgId,
        roles: [...record.roles],
        hash: record.tokenHash,
        expiresAt: new Date(record.expiresAt),
        usedAt: record.usedAt === null ? null : new Date(record.usedAt),
        vmId: record.vmId ?? null,
      }),
    );
  },
  list: async () =>
    (await run((db) => db.select().from(schema.registrationToken))).map((row) => ({
      orgId: row.orgId,
      roles: row.roles.filter(isVmRole),
      tokenHash: row.hash,
      expiresAt: row.expiresAt.getTime(),
      usedAt: row.usedAt === null ? null : row.usedAt.getTime(),
      ...(row.vmId === null ? {} : { vmId: row.vmId }),
    })),
});
