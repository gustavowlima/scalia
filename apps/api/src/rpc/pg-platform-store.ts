// The platform columns of service and release (spec 003): how a record is written to the row and read back. Kept out of
// pg-store.ts, which is already over the file-size limit (AGENTS.md); pg-store only calls these functions.
//
// A value that is absent from the record is not written: an upsert from a record that carries no platform values (for
// example a rename) must not clear values recorded earlier. The read decodes the jsonb command with a Schema, not a cast.
import { Option, Schema } from "effect";
import type * as schema from "@/db/schema";
import type { ReleaseRecord, ServiceRecord } from "@/rpc/store";

const CommandColumn = Schema.Array(Schema.String);

export type ServiceRow = typeof schema.service.$inferSelect;
export type ReleaseRow = typeof schema.release.$inferSelect;

// The columns of a service's platform values, for an insert or an upsert. Only the values the record carries.
export const servicePlatformColumns = (record: ServiceRecord) => ({
  ...(record.command === undefined ? {} : { command: [...record.command] }),
  ...(record.runUser === undefined ? {} : { runUser: record.runUser }),
  ...(record.pidsLimit === undefined ? {} : { pidsLimit: record.pidsLimit }),
});

// The record's platform values, as far as the row holds them. A null column is absent, not a default.
export const servicePlatformFromRow = (row: ServiceRow): Partial<ServiceRecord> => {
  const command = Option.getOrUndefined(
    Option.filter(
      Schema.decodeUnknownOption(CommandColumn)(row.command),
      (value) => value.length > 0,
    ),
  );
  return {
    ...(command === undefined ? {} : { command }),
    ...(row.runUser === null ? {} : { runUser: row.runUser }),
    ...(row.pidsLimit === null ? {} : { pidsLimit: row.pidsLimit }),
  };
};

export const releasePlatformColumns = (record: ReleaseRecord) => ({
  ...(record.imageRepository === undefined ? {} : { imageRepository: record.imageRepository }),
  ...(record.createdBy === undefined ? {} : { createdBy: record.createdBy }),
});

export const releasePlatformFromRow = (row: ReleaseRow): Partial<ReleaseRecord> => ({
  ...(row.imageRepository === null ? {} : { imageRepository: row.imageRepository }),
  ...(row.createdBy === null ? {} : { createdBy: row.createdBy }),
});
