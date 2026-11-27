// Real StorageProbePort on Bun's built-in S3 client (Bun 1.4). Each operation runs one request; a failure throws
// with the S3 error text, which validateStorageConnection reports as the failing step's cause.
import type { StorageProbePort } from "@/storage/connection";

export type S3ProbeOptions = {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
};

export const createS3Probe = (options: S3ProbeOptions): StorageProbePort => {
  const client = new Bun.S3Client({
    endpoint: options.endpoint,
    bucket: options.bucket,
    region: options.region,
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
  });
  return {
    put: async (key, body) => {
      await client.write(key, body);
    },
    get: (key) => client.file(key).text(),
    list: async (prefix) => {
      const page = await client.list({ prefix });
      return (page.contents ?? []).flatMap((item) => (item.key === undefined ? [] : [item.key]));
    },
    remove: (key) => client.delete(key),
    // ponytail: Bun.S3Client has no Object Lock query, so the probe cannot confirm it. The throw is reported as the
    // cause of the "Object Lock is off" warning, or of a refusal when the organization requires Object Lock.
    objectLockEnabled: async () => {
      throw new Error(
        "Bun's S3 client has no Object Lock query, so the bucket state cannot be read",
      );
    },
  };
};
