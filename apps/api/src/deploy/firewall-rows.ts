// The database side of the firewall apply (deploy/vm-firewall.ts): the replicas of every VM with the service port and the
// environment they belong to, and the VMs with their roles and WireGuard address. The ruleset is computed from these rows
// (network/vm-firewall.ts). A database failure is a defect (orDie), like replica-rows.ts.
import { and, eq, isNotNull } from "drizzle-orm";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { makePanelDrizzle } from "@/db/client";
import { environment, managedDatabase, project, release, replica, service, vm } from "@/db/schema";
import type { AddressRow } from "@/network/address-sets";
import type { FirewallReplica, FirewallVm } from "@/network/vm-firewall";

export class FirewallRows extends Context.Service<
  FirewallRows,
  {
    // Every replica with an address and an environment, as the ruleset reads it. A stopped replica has live false. A managed
    // database on the pair (databases/provision.ts) is a member too, with no port: its pair set holds it, so its traffic passes
    // the pair's antispoof and pair rules, and no edge reaches it.
    readonly replicas: Effect.Effect<ReadonlyArray<FirewallReplica>>;
    readonly vms: Effect.Effect<ReadonlyArray<FirewallVm>>;
    // The replicas with an address, with the names the internal DNS answers by (network/address-sets.ts).
    readonly addresses: Effect.Effect<ReadonlyArray<AddressRow>>;
  }
>()("api/deploy/FirewallRows") {}

const LIVE = ["placed", "running"];
const LIVE_DATABASE = ["creating", "ready"];
const decodeRoles = Schema.decodeUnknownOption(Schema.Array(Schema.String));

export const firewallRowsPostgres = Layer.effect(
  FirewallRows,
  Effect.gen(function* () {
    const db = yield* makePanelDrizzle;
    return FirewallRows.of({
      replicas: db
        .select({
          vmId: replica.vmId,
          ip: replica.ip,
          status: replica.status,
          envId: service.envId,
          port: service.port,
        })
        .from(replica)
        .innerJoin(release, eq(replica.releaseId, release.id))
        .innerJoin(service, eq(release.serviceId, service.id))
        .where(and(isNotNull(replica.ip), isNotNull(service.envId)))
        .pipe(
          Effect.orDie,
          Effect.map((rows) =>
            rows.flatMap(
              (row): Array<FirewallReplica> =>
                row.ip === null || row.envId === null
                  ? []
                  : [
                      {
                        vmId: row.vmId,
                        envId: row.envId,
                        ip: row.ip,
                        port: row.port,
                        live: row.status !== null && LIVE.includes(row.status),
                      },
                    ],
            ),
          ),
          Effect.flatMap((replicas) =>
            db
              .select({
                vmId: managedDatabase.vmId,
                ip: managedDatabase.ip,
                status: managedDatabase.status,
                envId: managedDatabase.envId,
              })
              .from(managedDatabase)
              .where(and(isNotNull(managedDatabase.ip), isNotNull(managedDatabase.vmId)))
              .pipe(
                Effect.orDie,
                Effect.map((rows) => [
                  ...replicas,
                  ...rows.flatMap(
                    (row): Array<FirewallReplica> =>
                      row.ip === null || row.vmId === null
                        ? []
                        : [
                            {
                              vmId: row.vmId,
                              envId: row.envId,
                              ip: row.ip,
                              port: null,
                              live: LIVE_DATABASE.includes(row.status),
                            },
                          ],
                  ),
                ]),
              ),
          ),
        ),
      addresses: db
        .select({
          vmId: replica.vmId,
          ip: replica.ip,
          status: replica.status,
          serviceName: service.name,
          envName: environment.name,
          projectSlug: project.slug,
        })
        .from(replica)
        .innerJoin(release, eq(replica.releaseId, release.id))
        .innerJoin(service, eq(release.serviceId, service.id))
        .innerJoin(environment, eq(service.envId, environment.id))
        .innerJoin(project, eq(environment.projectId, project.id))
        .where(and(isNotNull(replica.ip), isNotNull(service.name)))
        .pipe(
          Effect.orDie,
          Effect.map((rows) =>
            rows.flatMap(
              (row): Array<AddressRow> =>
                row.ip === null || row.status === null || row.serviceName === null
                  ? []
                  : [
                      {
                        vmId: row.vmId,
                        ip: row.ip,
                        status: row.status,
                        serviceName: row.serviceName,
                        envName: row.envName,
                        projectSlug: row.projectSlug,
                      },
                    ],
            ),
          ),
        ),
      vms: db
        .select({ id: vm.id, roles: vm.roles, wgIp: vm.wgIp })
        .from(vm)
        .pipe(
          Effect.orDie,
          Effect.map((rows) =>
            rows.map(
              (row): FirewallVm => ({
                id: row.id,
                roles: Option.getOrElse(decodeRoles(row.roles), (): ReadonlyArray<string> => []),
                wgIp: row.wgIp,
              }),
            ),
          ),
        ),
    });
  }),
);
