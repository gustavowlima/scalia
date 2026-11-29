// Real StorageProbePort on Bun's built-in S3 client (Bun 1.4). Each operation runs one request; a failure throws
// with the S3 error text, which validateStorageConnection reports as the failing step's cause.

import { createHash } from "node:crypto";
import type { StorageProbePort } from "@/storage/connection";
import { signV4 } from "@/storage/sigv4";

export type S3ProbeOptions = {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
};

const EMPTY_SHA256 = createHash("sha256").update("").digest("hex");
const amzDateNow = (): string => new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
const errorCode = (xml: string): string =>
  xml.match(/<Code>([^<]+)<\/Code>/)?.[1] ?? "no error code";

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
    // Path-style request, which every S3-compatible provider in ADR-030 accepts. A missing configuration means
    // Object Lock was never enabled on the bucket.
    objectLockEnabled: async () => {
      const url = new URL(`/${options.bucket}?object-lock`, options.endpoint);
      const headers = signV4({
        method: "GET",
        url,
        headers: {},
        payloadSha256: EMPTY_SHA256,
        amzDate: amzDateNow(),
        region: options.region,
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      });
      const response = await fetch(url, { headers });
      const body = await response.text();
      if (response.ok) return /<ObjectLockEnabled>Enabled<\/ObjectLockEnabled>/.test(body);
      if (response.status === 404 && body.includes("ObjectLockConfigurationNotFoundError"))
        return false;
      throw new Error(`GetObjectLockConfiguration answered ${response.status}: ${errorCode(body)}`);
    },
  };
};
