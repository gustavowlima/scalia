import { expect, test } from "bun:test";
import {
  minimalPolicy,
  removeConnection,
  type StorageConnection,
  type StorageConnectionInput,
  type StorageProbePort,
  validateStorageConnection,
} from "@/storage/connection";

// In-memory S3 stand-in: the port is the only way the module touches storage.
const fakePort = (overrides: Partial<StorageProbePort> = {}): StorageProbePort => {
  const objects = new Map<string, string>();
  return {
    put: async (key, body) => {
      objects.set(key, body);
    },
    get: async (key) => {
      const body = objects.get(key);
      if (body === undefined) throw new Error(`no object at ${key}`);
      return body;
    },
    list: async (prefix) => [...objects.keys()].filter((key) => key.startsWith(prefix)),
    remove: async (key) => {
      objects.delete(key);
    },
    objectLockEnabled: async () => true,
    ...overrides,
  };
};

const valid: StorageConnectionInput = {
  endpoint: "https://s3.example.com",
  bucket: "acme-backups",
  region: "us-east-1",
  prefix: "acme/shop/prod/db",
  objectLock: true,
  credentialSecretName: "STORAGE_ACCESS_KEY",
  organizationRequiresObjectLock: false,
};

test("a valid connection passes all four steps and is validated", async () => {
  const result = await validateStorageConnection(valid, fakePort());
  expect(result.ok).toBe(true);
  expect(result.steps.map((step) => [step.name, step.pass])).toEqual([
    ["write", true],
    ["read", true],
    ["list", true],
    ["delete", true],
  ]);
  if (result.ok) {
    expect(result.value.status).toBe("validated");
    expect(result.value.prefix).toBe("acme/shop/prod/db/");
    expect(result.warnings).toEqual([]);
  }
});

test("a failed write step fails the connection and skips the rest", async () => {
  const port = fakePort({
    put: async () => {
      throw new Error("AccessDenied");
    },
  });
  const result = await validateStorageConnection(valid, port);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  // The thrown "AccessDenied" stays out of the cause (it is raw provider text); the step name and the fixed text remain.
  expect(result.cause).toContain("write step failed: the object store did not accept the request");
  expect(result.cause).not.toContain("AccessDenied");
  expect(result.fix.length).toBeGreaterThan(0);
  expect(result.steps.map((step) => step.pass)).toEqual([false, false, false, false]);
});

test("a failed delete step fails the connection even when the other steps pass", async () => {
  const port = fakePort({
    remove: async () => {
      throw new Error("AccessDenied");
    },
  });
  const result = await validateStorageConnection(valid, port);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.cause).toContain("delete step failed");
});

test("a read-back that differs from the write fails the read step", async () => {
  const port = fakePort({ get: async () => "tampered" });
  const result = await validateStorageConnection(valid, port);
  expect(result.steps.find((step) => step.name === "read")?.pass).toBe(false);
  expect(result.ok).toBe(false);
});

test("missing Object Lock is a warning, and a refusal when the organization requires it", async () => {
  const off = fakePort({ objectLockEnabled: async () => false });
  const warned = await validateStorageConnection(valid, off);
  expect(warned.ok).toBe(true);
  if (warned.ok) {
    expect(warned.value.objectLock).toBe(false);
    expect(warned.warnings).toHaveLength(1);
  }
  const required = await validateStorageConnection(
    { ...valid, organizationRequiresObjectLock: true },
    off,
  );
  expect(required.ok).toBe(false);
});

test("an Object Lock check that throws counts as not enabled and says why", async () => {
  const port = fakePort({
    objectLockEnabled: async () => {
      throw new Error("AccessDenied on GetBucketObjectLockConfiguration");
    },
  });
  const result = await validateStorageConnection(valid, port);
  expect(result.ok).toBe(true);
  // The thrown text is not returned; the warning says the setting could not be read.
  if (result.ok) {
    expect(result.warnings[0]).toContain("the object store did not report its Object Lock setting");
    expect(result.warnings[0]).not.toContain("AccessDenied");
  }
});

test("plain http, userinfo and private IP literals are refused before any storage call", async () => {
  const touched = { count: 0 };
  const port = fakePort({
    put: async () => {
      touched.count += 1;
    },
  });
  const endpoints = [
    "http://s3.example.com",
    "https://user:pass@s3.example.com",
    "https://10.1.2.3",
    "https://192.168.0.10",
    "https://172.20.0.1",
    "https://169.254.169.254",
    "https://[fd00::1]",
  ];
  for (const endpoint of endpoints) {
    const result = await validateStorageConnection({ ...valid, endpoint }, port);
    expect(result.ok).toBe(false);
  }
  expect(touched.count).toBe(0);
});

test("a public IP literal is accepted as an endpoint", async () => {
  const result = await validateStorageConnection(
    { ...valid, endpoint: "https://8.8.8.8" },
    fakePort(),
  );
  expect(result.ok).toBe(true);
});

test("a raw token or a lowercase name is refused as the credential reference", async () => {
  for (const credentialSecretName of ["storage_key", "ghp_token", "STORAGE-KEY"]) {
    const result = await validateStorageConnection({ ...valid, credentialSecretName }, fakePort());
    expect(result.ok).toBe(false);
  }
});

test("a prefix must be org/project/env/resource", async () => {
  for (const prefix of ["acme/shop/prod", "acme/shop/prod/db/extra", "Acme/shop/prod/db"]) {
    const result = await validateStorageConnection({ ...valid, prefix }, fakePort());
    expect(result.ok).toBe(false);
  }
});

test("minimalPolicy allows only the bucket prefix and never DeleteBucket", () => {
  const policy = minimalPolicy("acme-backups", "acme/shop/prod/db");
  expect(policy).not.toContain("DeleteBucket");
  expect(policy).not.toContain('"s3:*"');
  expect(policy).toContain("arn:aws:s3:::acme-backups/acme/shop/prod/db/*");
  expect(JSON.parse(policy).Version).toBe("2012-10-17");
});

const stored: StorageConnection = {
  endpoint: "https://s3.example.com",
  bucket: "acme-backups",
  region: "us-east-1",
  prefix: "acme/shop/prod/db/",
  objectLock: true,
  credentialSecretName: "STORAGE_ACCESS_KEY",
  status: "validated",
};

test("removeConnection refuses while a database uses it and lists the dependents", () => {
  const result = removeConnection(stored, [{ kind: "managed_database", name: "shop-prod" }]);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.cause).toContain("managed_database shop-prod");
    expect(result.fix.length).toBeGreaterThan(0);
  }
});

test("removeConnection accepts an unused connection", () => {
  expect(removeConnection(stored, [])).toEqual({ ok: true, value: null });
});
