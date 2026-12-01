// Managed Postgres creation (ADR-029, ADR-030). Pure: returns the record to persist, never a secret value.
import type { ResourceClassName } from "@scalia/domain";
import type { Result } from "@/domains/custom";
import type { StorageConnection } from "@/storage/connection";

// The supported major versions: the ones the Scalia Postgres image runs (images/postgres), which the database unit and the
// restore plan also assume (bug postgres-version-default). Change this list only with a new image.
export const POSTGRES_VERSIONS = [18] as const;
export type PostgresVersion = (typeof POSTGRES_VERSIONS)[number];

// Named classes from the domain, without "custom": a database takes a fixed tier.
export const DATABASE_SIZE_CLASSES = [
  "nano",
  "micro",
  "small",
  "medium",
  "large",
] as const satisfies ReadonlyArray<ResourceClassName>;
export type DatabaseSizeClass = (typeof DATABASE_SIZE_CLASSES)[number];

// PROPOSAL: the secret that holds the connection string, scoped to the environment.
export const DATABASE_URL_SECRET = "DATABASE_URL";

export type DatabaseEnvironment = {
  readonly name: string;
  readonly kind: "standard" | "preview";
};

export type ManagedDatabase = {
  readonly environment: string;
  readonly version: PostgresVersion;
  readonly sizeClass: DatabaseSizeClass;
  readonly storageConnection: StorageConnection | null;
  // A reference by name. The connection string lives in the secret store, never in this record.
  readonly connectionSecret: typeof DATABASE_URL_SECRET;
  readonly backup: "pitr" | "none";
  readonly status: "creating";
};

const refuse = (cause: string, fix: string) => ({ ok: false as const, cause, fix });

const isPostgresVersion = (value: number): value is PostgresVersion =>
  (POSTGRES_VERSIONS as ReadonlyArray<number>).includes(value);

const isSizeClass = (value: string): value is DatabaseSizeClass =>
  (DATABASE_SIZE_CLASSES as ReadonlyArray<string>).includes(value);

export const createManagedDatabase = (input: {
  readonly environment: DatabaseEnvironment;
  readonly version: number;
  readonly sizeClass: string;
  readonly storageConnection: StorageConnection | null;
}): Result<ManagedDatabase> => {
  const { environment, version, sizeClass, storageConnection } = input;
  if (!isPostgresVersion(version))
    return refuse(
      `Postgres ${version} is not supported`,
      `Use one of: ${POSTGRES_VERSIONS.join(", ")}`,
    );
  if (!isSizeClass(sizeClass))
    return refuse(
      `size class "${sizeClass}" is not a database size`,
      `Use one of: ${DATABASE_SIZE_CLASSES.join(", ")}`,
    );

  const preview = environment.kind === "preview";
  // A preview database may skip backups. Any other environment needs a validated storage connection.
  if (storageConnection === null && !preview)
    return refuse(
      `environment ${environment.name} is not a preview and has no storage connection.`,
      "Connect an S3 storage with storage connect, validate it, then create the database",
    );
  if (storageConnection !== null && storageConnection.status !== "validated")
    return refuse(
      `storage connection for ${storageConnection.bucket}/${storageConnection.prefix} did not pass validation`,
      "Fix the failed storage step and validate the connection again",
    );

  return {
    ok: true,
    value: {
      environment: environment.name,
      version,
      sizeClass,
      storageConnection,
      connectionSecret: DATABASE_URL_SECRET,
      backup: storageConnection === null ? "none" : "pitr",
      status: "creating",
    },
  };
};
