import { expect, test } from "bun:test";
import { createS3Probe } from "@/storage/s3-port";
import { signV4 } from "@/storage/sigv4";

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

// The AWS documentation example for a GET with a Range header (Signature Version 4, S3, us-east-1).
test("signV4 reproduces the AWS documented signature for a ranged GET", () => {
  const headers = signV4({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
    headers: { Range: "bytes=0-9" },
    payloadSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    amzDate: "20130524T000000Z",
    region: "us-east-1",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  });
  expect(headers.authorization).toBe(
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
});

// A local stand-in for the bucket: it answers GetObjectLockConfiguration the way S3 does.
const bucketAnswering = (respond: (req: Request) => Response) => {
  // Bun reuses a server Request after its handler returns, so the request is copied while it is live.
  const seen: Array<{ readonly headers: Headers }> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      seen.push({ headers: new Headers(req.headers) });
      return respond(req);
    },
  });
  return { server, seen, endpoint: `http://127.0.0.1:${server.port}` };
};

const probeFor = (endpoint: string) =>
  createS3Probe({
    endpoint,
    bucket: "acme-backups",
    region: "us-east-1",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "not-a-real-secret",
  });

test("Object Lock is reported on when the bucket configuration says Enabled, and the request is signed", async () => {
  const bucket = bucketAnswering(
    () =>
      new Response(
        "<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled></ObjectLockConfiguration>",
        { status: 200 },
      ),
  );
  try {
    expect(await probeFor(bucket.endpoint).objectLockEnabled()).toBe(true);
    // The probe signed GET <endpoint>/acme-backups?object-lock: the same request, signed here, must give the same
    // authorization, so the path and query were the ones sent.
    const sent = bucket.seen[0];
    if (sent === undefined) throw new Error("the probe sent no request");
    const expected = signV4({
      method: "GET",
      url: new URL(`${bucket.endpoint}/acme-backups?object-lock`),
      headers: {},
      payloadSha256: EMPTY_SHA256,
      amzDate: sent.headers.get("x-amz-date") ?? "",
      region: "us-east-1",
      accessKeyId: "AKIAEXAMPLE",
      secretAccessKey: "not-a-real-secret",
    });
    expect(sent.headers.get("authorization")).toBe(expected.authorization ?? "no authorization");
  } finally {
    bucket.server.stop(true);
  }
});

test("a bucket without an Object Lock configuration is reported off, not as an error", async () => {
  const bucket = bucketAnswering(
    () =>
      new Response("<Error><Code>ObjectLockConfigurationNotFoundError</Code></Error>", {
        status: 404,
      }),
  );
  try {
    expect(await probeFor(bucket.endpoint).objectLockEnabled()).toBe(false);
  } finally {
    bucket.server.stop(true);
  }
});

test("a refused configuration read throws with the S3 error code, so the cause is reported", async () => {
  const bucket = bucketAnswering(
    () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }),
  );
  try {
    await expect(probeFor(bucket.endpoint).objectLockEnabled()).rejects.toThrow("AccessDenied");
  } finally {
    bucket.server.stop(true);
  }
});
