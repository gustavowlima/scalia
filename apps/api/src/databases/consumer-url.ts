// DATABASE_URL for the services that consume a database (FR-027): the web records the consumers (database.update), and each
// consumer's replicas get the URL with their secrets at the next deploy (deploy/replica-secrets.ts linkedFor). The URL names the
// database's address on the environment's pair and its password, the project secret provisioning made (databases/provision.ts).
// Only a ready database with an address is linked.
import { Conflict } from "@scalia/contracts";
import type { DeliveredSecret } from "@scalia/delivery";
import { and, eq, isNotNull } from "drizzle-orm";
import { Effect } from "effect";
import { passwordSecretOf } from "@/databases/provision";
import type { makePanelDrizzle } from "@/db/client";
import { databaseConsumer, environment, managedDatabase } from "@/db/schema";
import type { SecretKeys } from "@/rpc/handlers";
import type { Store } from "@/rpc/store";
import { openCurrent } from "@/secrets/stored";

type PanelDrizzle = Effect.Success<typeof makePanelDrizzle>;

export const databaseUrl = (password: string, ip: string): string =>
  `postgresql://postgres:${encodeURIComponent(password)}@${ip}:5432/postgres`;

export const databaseUrlsFor =
  (db: PanelDrizzle, store: Store, keys: SecretKeys) =>
  (serviceId: string): Effect.Effect<ReadonlyArray<DeliveredSecret>, Conflict> =>
    Effect.gen(function* () {
      const rows = yield* db
        .select({
          id: managedDatabase.id,
          ip: managedDatabase.ip,
          projectId: environment.projectId,
        })
        .from(databaseConsumer)
        .innerJoin(managedDatabase, eq(databaseConsumer.databaseId, managedDatabase.id))
        .innerJoin(environment, eq(managedDatabase.envId, environment.id))
        .where(
          and(
            eq(databaseConsumer.serviceId, serviceId),
            eq(managedDatabase.status, "ready"),
            isNotNull(managedDatabase.ip),
          ),
        )
        .pipe(Effect.orDie);
      // ponytail: one DATABASE_URL per service; a service that consumes several databases gets the first. Name the others
      // when a spec asks for more than one.
      const first = rows[0];
      if (first === undefined || first.ip === null) return [];
      const scope = { scopeType: "project" as const, scopeId: first.projectId };
      const fail = (cause: string) =>
        new Conflict({
          cause,
          fix: "Create the database again so its password is recorded, then deploy again",
        });
      const secret = yield* Effect.promise(() =>
        store.secrets.get(scope, passwordSecretOf(first.id)),
      );
      if (secret === undefined || secret.deleted)
        return yield* Effect.fail(fail(`database ${first.id} has no recorded password`));
      const key = yield* Effect.promise(() => keys.dataKey(scope));
      if (!key.ok) return yield* Effect.fail(new Conflict({ cause: key.cause, fix: key.fix }));
      const password = yield* Effect.tryPromise({
        try: () => openCurrent(secret, key.key),
        catch: () => fail(`the password of database ${first.id} could not be opened`),
      });
      return [
        {
          name: "DATABASE_URL",
          version: 1,
          value: databaseUrl(new TextDecoder().decode(password), first.ip),
        },
      ];
    });
