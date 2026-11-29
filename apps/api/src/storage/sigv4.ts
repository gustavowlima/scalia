// AWS Signature Version 4 for one bodyless request. Bun's S3 client has no call for a bucket subresource such as
// ?object-lock, so the storage probe signs that GET itself. Only the headers it is given are signed, plus host.
import { createHash, createHmac } from "node:crypto";

export type SigV4Request = {
  readonly method: "GET";
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;
  readonly payloadSha256: string;
  readonly amzDate: string; // YYYYMMDDTHHMMSSZ
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
};

const sha256Hex = (data: string): string => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string): Buffer =>
  createHmac("sha256", key).update(data).digest();

// Returns every header to send: the given ones, host, x-amz-date, and the authorization.
export const signV4 = (request: SigV4Request): Record<string, string> => {
  const date = request.amzDate.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries({
    ...request.headers,
    host: request.url.host,
    "x-amz-date": request.amzDate,
    "x-amz-content-sha256": request.payloadSha256,
  }))
    headers[name.toLowerCase()] = value.trim();
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(";");
  const canonicalHeaders = names.map((name) => `${name}:${headers[name]}\n`).join("");
  const canonicalQuery = [...request.url.searchParams]
    .map(([key, value]) => [encodeURIComponent(key), encodeURIComponent(value)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const canonicalRequest = [
    request.method,
    request.url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    request.payloadSha256,
  ].join("\n");
  const scope = `${date}/${request.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    request.amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${request.secretAccessKey}`, date), request.region), "s3"),
    "aws4_request",
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${request.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
};
