import { afterAll, expect, test } from "bun:test";
import { generateKey } from "@/crypto/envelope";
import type { SecretKeys } from "@/rpc/handlers";
import { createInMemoryStore } from "@/rpc/store";
import { createSecretVersion } from "@/secrets/versions";
import { secretStorageProbe } from "@/storage/secret-probe";

// T064 (ADR-030): the probe reads the S3 credential from the organization secret the connection names, opened with the
// organization's data key, and signs its S3 requests with it.
const ORG = "org-1";
const dek = generateKey();
const keys: SecretKeys = { dataKey: async () => ({ ok: true, key: dek }) };

const requests: Array<{ method: string; authorization: string }> = [];
const s3 = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    requests.push({
      method: request.method,
      authorization: request.headers.get("authorization") ?? "",
    });
    return new Response(null, { status: 200 });
  },
});
afterAll(() => s3.stop(true));

const input = (credentialSecretName: string) => ({
  endpoint: `http://127.0.0.1:${s3.port}`,
  bucket: "backups",
  region: "us-east-1",
  prefix: "",
  objectLock: true,
  credentialSecretName,
  organizationRequiresObjectLock: false,
});

const storeWith = async (name: string, value: string) => {
  const store = createInMemoryStore();
  const version = await createSecretVersion(
    [],
    dek,
    new TextEncoder().encode(value),
    `org/${ORG}/${name}`,
  );
  await store.secrets.put({
    scopeType: "org",
    scopeId: ORG,
    name,
    deleted: false,
    versions: [version],
  });
  return store;
};

test("the probe signs its S3 requests with the access key held in the organization secret", async () => {
  const store = await storeWith(
    "s3",
    JSON.stringify({ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalr" }),
  );
  const probe = secretStorageProbe(store, keys)(input("s3"), ORG);
  await probe.put("scalia-probe.txt", "ok");
  expect(requests.at(-1)?.method).toBe("PUT");
  expect(requests.at(-1)?.authorization).toContain("Credential=AKIDEXAMPLE/");
});

test("a missing secret is refused with the value format to create, before any S3 request", async () => {
  const before = requests.length;
  const probe = secretStorageProbe(createInMemoryStore(), keys)(input("s3"), ORG);
  await expect(probe.put("k", "v")).rejects.toThrow('"accessKeyId"');
  expect(requests.length).toBe(before);
});

test("a secret that is not a credential is refused with the format, and its value is not echoed", async () => {
  const store = await storeWith("s3", "plain-text-not-json");
  const probe = secretStorageProbe(store, keys)(input("s3"), ORG);
  const error = await probe.put("k", "v").then(
    () => undefined,
    (e: Error) => e,
  );
  expect(error?.message).toContain("is not an S3 credential");
  expect(error?.message).not.toContain("plain-text-not-json");
});
