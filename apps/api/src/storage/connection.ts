// Storage connections for backups (ADR-030). Pure: the S3 client is a port that the caller injects.
// Tests fake the port; no network is opened here.
import { SecretName } from "@scalia/domain";
import { Schema } from "effect";
import type { Result } from "@/domains/custom";

export type StorageConnectionInput = {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly prefix: string;
  // Declared by the operator: the bucket was created with Object Lock on.
  readonly objectLock: boolean;
  readonly credentialSecretName: string;
  // Organization policy (ADR-030): when true, a bucket without Object Lock is refused.
  readonly organizationRequiresObjectLock: boolean;
};

// Persisted record. Only a "validated" connection can back a managed database outside preview.
export type StorageConnection = {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  // org/project/env/resource/ with the trailing slash
  readonly prefix: string;
  // Effective value: declared and confirmed on the bucket.
  readonly objectLock: boolean;
  readonly credentialSecretName: string;
  readonly status: "validated" | "failed";
};

// The S3 client, injected. Production wires the real client outside this module.
export type StorageProbePort = {
  readonly put: (key: string, body: string) => Promise<void>;
  readonly get: (key: string) => Promise<string>;
  readonly list: (prefix: string) => Promise<ReadonlyArray<string>>;
  readonly remove: (key: string) => Promise<void>;
  readonly objectLockEnabled: () => Promise<boolean>;
};

export type StorageStepName = "write" | "read" | "list" | "delete";

export type StorageStep = {
  readonly name: StorageStepName;
  readonly pass: boolean;
  readonly cause: string | null;
};

export type StorageValidation =
  | {
      readonly ok: true;
      readonly value: StorageConnection;
      readonly steps: ReadonlyArray<StorageStep>;
      readonly warnings: ReadonlyArray<string>;
    }
  | {
      readonly ok: false;
      readonly cause: string;
      readonly fix: string;
      readonly steps: ReadonlyArray<StorageStep>;
      readonly warnings: ReadonlyArray<string>;
    };

export type StorageDependent = { readonly kind: "managed_database"; readonly name: string };

const refuse = (cause: string, fix: string) => ({ ok: false as const, cause, fix });

const FIXES: Record<StorageStepName, string> = {
  write:
    "Check that the credential may write under the prefix (s3:PutObject) and that the endpoint and bucket are correct",
  read: "Check that the credential may read under the prefix (s3:GetObject)",
  list: "Check that the credential may list under the prefix (s3:ListBucket with the prefix condition)",
  delete: "Check that the credential may delete under the prefix (s3:DeleteObject)",
};

const PROBE_DIR = ".scalia-probe/";
const PROBE_BODY = "scalia-probe";
const SEGMENT = /^[a-z0-9-]{1,40}$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
// [base, prefix length] pairs for the IPv4 ranges that are never public.
const PRIVATE_V4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
];

const ipv4ToInt = (ip: string): number =>
  ip.split(".").reduce((acc, octet) => acc * 256 + Number(octet), 0);

const inCidr = (ip: number, [base, bits]: readonly [string, number]): boolean => {
  const size = 2 ** (32 - bits);
  return Math.floor(ip / size) === Math.floor(ipv4ToInt(base) / size);
};

// Bracketed IPv6 hostnames from URL: loopback, unspecified, unique local, link local, mapped IPv4.
const isPrivateIpLiteral = (host: string): boolean => {
  if (host.startsWith("[")) {
    const v6 = host.slice(1, -1);
    return (
      v6 === "::1" ||
      v6 === "::" ||
      /^f[cd]/.test(v6) ||
      /^fe[89ab]/.test(v6) ||
      v6.startsWith("::ffff:")
    );
  }
  return IPV4.test(host) && PRIVATE_V4.some((cidr) => inCidr(ipv4ToInt(host), cidr));
};

// The thrown text of a failed probe stays out of the result: the step names what failed, and FIXES names the next action.
const PROBE_REFUSED = "the object store did not accept the request";

const checkEndpoint = (raw: string): Result<string> => {
  if (!URL.canParse(raw))
    return refuse(
      "endpoint is not a valid URL",
      "Use a full URL, for example https://s3.example.com",
    );
  const url = new URL(raw);
  if (url.protocol !== "https:")
    return refuse(
      `endpoint uses ${url.protocol} and only https is accepted`,
      "Change the endpoint to https://",
    );
  if (url.username !== "" || url.password !== "")
    return refuse(
      "endpoint contains user:pass credentials",
      "Remove the userinfo and pass the credential as a secret name",
    );
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "")
    return refuse(
      "endpoint has a path, query or fragment",
      "Use only the scheme, host and port, for example https://s3.example.com",
    );
  if (isPrivateIpLiteral(url.hostname))
    return refuse(
      `endpoint ${url.hostname} is a private IP literal`,
      "Use a public host name for the storage endpoint",
    );
  return { ok: true, value: url.origin };
};

// Returns the prefix with its trailing slash. Callers validate with checkPrefix first.
const normalizePrefix = (prefix: string): string => (prefix.endsWith("/") ? prefix : `${prefix}/`);

const checkPrefix = (prefix: string): Result<string> => {
  const parts = normalizePrefix(prefix).split("/");
  // split leaves one empty last segment because the prefix ends with "/"
  const segments = parts.slice(0, -1);
  if (segments.length !== 4 || !segments.every((segment) => SEGMENT.test(segment)))
    return refuse(
      `prefix "${prefix}" is not org/project/env/resource`,
      "Use four lowercase segments, for example acme/shop/prod/db",
    );
  return { ok: true, value: normalizePrefix(prefix) };
};

type CheckedInput = { readonly endpoint: string; readonly prefix: string };

const checkInput = (input: StorageConnectionInput): Result<CheckedInput> => {
  const endpoint = checkEndpoint(input.endpoint);
  if (!endpoint.ok) return endpoint;
  if (!BUCKET.test(input.bucket))
    return refuse(
      `bucket "${input.bucket}" is not a valid S3 bucket name`,
      "Use 3 to 63 lowercase letters, digits, dots or hyphens",
    );
  if (input.region.trim() === "")
    return refuse("region is empty", "Set the bucket region, for example us-east-1");
  const prefix = checkPrefix(input.prefix);
  if (!prefix.ok) return prefix;
  if (!Schema.is(SecretName)(input.credentialSecretName))
    return refuse(
      "credentialSecretName is not a secret name",
      "Use uppercase letters, digits and underscores only, for example STORAGE_ACCESS_KEY",
    );
  return { ok: true, value: { endpoint: endpoint.value, prefix: prefix.value } };
};

const attempt = async (
  name: StorageStepName,
  action: () => Promise<unknown>,
): Promise<StorageStep> => {
  try {
    await action();
    return { name, pass: true, cause: null };
  } catch {
    return { name, pass: false, cause: PROBE_REFUSED };
  }
};

// Write, read, list, delete on one probe object. A failed write skips the rest: nothing was stored.
// Delete still runs after a failed read or list, so the probe object does not stay behind.
const runProbe = async (
  port: StorageProbePort,
  key: string,
): Promise<ReadonlyArray<StorageStep>> => {
  const write = await attempt("write", () => port.put(key, PROBE_BODY));
  if (!write.pass) {
    return [
      write,
      ...(["read", "list", "delete"] as const).map((name) => ({
        name,
        pass: false,
        cause: "not run: the write step failed",
      })),
    ];
  }
  const read = await attempt("read", async () => {
    if ((await port.get(key)) !== PROBE_BODY)
      throw new Error("the object read back differs from the object written");
  });
  const list = await attempt("list", async () => {
    if (!(await port.list(key)).includes(key))
      throw new Error("the probe object is not listed under its key");
  });
  const remove = await attempt("delete", () => port.remove(key));
  return [write, read, list, remove];
};

export const validateStorageConnection = async (
  input: StorageConnectionInput,
  port: StorageProbePort,
): Promise<StorageValidation> => {
  const checked = checkInput(input);
  if (!checked.ok)
    return { ok: false, cause: checked.cause, fix: checked.fix, steps: [], warnings: [] };
  const { endpoint, prefix } = checked.value;
  const steps = await runProbe(port, `${prefix}${PROBE_DIR}${Bun.randomUUIDv7()}`);
  const failed = steps.find((step) => !step.pass);
  if (failed)
    return {
      ok: false,
      cause: `${failed.name} step failed: ${failed.cause ?? "unknown cause"}`,
      fix: FIXES[failed.name],
      steps,
      warnings: [],
    };

  const lock = await detectObjectLock(port);
  const objectLock = input.objectLock && lock.enabled;
  const warnings: string[] = [];
  if (!objectLock) {
    const detail = lock.cause === null ? "" : ` (${lock.cause})`;
    if (input.organizationRequiresObjectLock)
      return {
        ok: false,
        cause: `organization policy requires Object Lock and it is not on for ${input.bucket}${detail}`,
        fix: "Enable Object Lock on the bucket and declare it, or ask the organization admin to lift the requirement",
        steps,
        warnings,
      };
    warnings.push(
      `Object Lock is off for ${input.bucket}: whoever holds the credential can delete the backups${detail}`,
    );
  }
  return {
    ok: true,
    value: {
      endpoint,
      bucket: input.bucket,
      region: input.region,
      prefix,
      objectLock,
      credentialSecretName: input.credentialSecretName,
      status: "validated",
    },
    steps,
    warnings,
  };
};

// A read error is reported as "not enabled" with its cause, so the warning or refusal explains why.
const detectObjectLock = async (
  port: StorageProbePort,
): Promise<{ readonly enabled: boolean; readonly cause: string | null }> => {
  try {
    return { enabled: await port.objectLockEnabled(), cause: null };
  } catch {
    return { enabled: false, cause: "the object store did not report its Object Lock setting" };
  }
};

// IAM policy for one organization prefix. It has no DeleteBucket and no wildcard action.
export const minimalPolicy = (bucket: string, prefix: string): string => {
  const scope = normalizePrefix(prefix);
  return JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "ListOwnPrefix",
          Effect: "Allow",
          Action: ["s3:ListBucket"],
          Resource: `arn:aws:s3:::${bucket}`,
          Condition: { StringLike: { "s3:prefix": [`${scope}*`] } },
        },
        {
          Sid: "ObjectsOwnPrefix",
          Effect: "Allow",
          Action: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
          Resource: `arn:aws:s3:::${bucket}/${scope}*`,
        },
        {
          Sid: "ReadObjectLockState",
          Effect: "Allow",
          Action: ["s3:GetBucketObjectLockConfiguration"],
          Resource: `arn:aws:s3:::${bucket}`,
        },
      ],
    },
    null,
    2,
  );
};

// A connection in use cannot be removed (FR-053). The cause lists every dependent.
export const removeConnection = (
  connection: StorageConnection,
  usedBy: ReadonlyArray<StorageDependent>,
): Result<null> => {
  if (usedBy.length === 0) return { ok: true, value: null };
  const list = usedBy.map((dependent) => `${dependent.kind} ${dependent.name}`).join(", ");
  return refuse(
    `storage ${connection.bucket}/${connection.prefix} is used by ${list}`,
    "Remove or move those databases first, then remove this connection",
  );
};
