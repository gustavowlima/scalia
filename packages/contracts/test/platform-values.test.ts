import { expect, test } from "bun:test";
import { Schema } from "effect";
import { DeployStartRequest, ServiceCreateRequest, ServiceUpdateRequest } from "@/panel";

// spec 003: the wire shape of the platform values (FR-001, FR-002, FR-004, FR-005). Each field is checked at both ends
// of its range, so a change to a bound fails here, not in the handler.

const DIGEST = `sha256:${"a".repeat(64)}`;
const base = {
  serviceId: "s1",
  envId: "e1",
  name: "api",
  port: 8080,
  replicas: 1,
  exposed: false,
  healthCheck: { path: "/h", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
  idempotencyKey: "k1",
};

const create = Schema.decodeUnknownSync(ServiceCreateRequest);
const update = Schema.decodeUnknownSync(ServiceUpdateRequest);
const deploy = Schema.decodeUnknownSync(DeployStartRequest);

const refused = (decode: (value: unknown) => unknown, value: unknown): boolean => {
  try {
    decode(value);
    return false;
  } catch {
    return true;
  }
};

test("repository: a path with no tag or digest is accepted, with a port on the host allowed", () => {
  expect(
    refused(deploy, { serviceId: "s1", imageDigest: DIGEST, repository: "registry.example/app" }),
  ).toBe(false);
  expect(
    refused(deploy, {
      serviceId: "s1",
      imageDigest: DIGEST,
      repository: "registry.example:5000/team/app",
    }),
  ).toBe(false);
});

test("repository: a tag, a digest or an empty value is refused", () => {
  expect(
    refused(deploy, {
      serviceId: "s1",
      imageDigest: DIGEST,
      repository: "registry.example/app:1.2",
    }),
  ).toBe(true);
  expect(
    refused(deploy, {
      serviceId: "s1",
      imageDigest: DIGEST,
      repository: "registry.example/app@sha256:abc",
    }),
  ).toBe(true);
  expect(refused(deploy, { serviceId: "s1", imageDigest: DIGEST, repository: "" })).toBe(true);
  expect(refused(deploy, { serviceId: "s1", imageDigest: DIGEST })).toBe(true);
});

test("command: one argument is the lower bound, 64 the upper; an empty argument and 65 are refused", () => {
  expect(refused(create, { ...base, command: ["node"] })).toBe(false);
  expect(refused(create, { ...base, command: Array.from({ length: 64 }, (_, i) => `a${i}`) })).toBe(
    false,
  );
  expect(refused(create, { ...base, command: [] })).toBe(true);
  expect(refused(create, { ...base, command: ["node", ""] })).toBe(true);
  expect(refused(create, { ...base, command: Array.from({ length: 65 }, (_, i) => `a${i}`) })).toBe(
    true,
  );
});

test("runUser: 1 and 2147483647 are accepted; 0 (root) and 2147483648 are refused", () => {
  expect(refused(create, { ...base, runUser: 1 })).toBe(false);
  expect(refused(create, { ...base, runUser: 2147483647 })).toBe(false);
  expect(refused(create, { ...base, runUser: 0 })).toBe(true);
  expect(refused(create, { ...base, runUser: 2147483648 })).toBe(true);
});

test("pidsLimit: 256 and 4096 are accepted; 255 and 4097 are refused", () => {
  expect(refused(create, { ...base, pidsLimit: 256 })).toBe(false);
  expect(refused(create, { ...base, pidsLimit: 4096 })).toBe(false);
  expect(refused(create, { ...base, pidsLimit: 255 })).toBe(true);
  expect(refused(create, { ...base, pidsLimit: 4097 })).toBe(true);
});

test("service.update accepts the three values alone, and the create request still accepts none", () => {
  expect(
    refused(update, {
      serviceId: "s1",
      command: ["node"],
      runUser: 10001,
      pidsLimit: 256,
      idempotencyKey: "k2",
    }),
  ).toBe(false);
  expect(refused(create, base)).toBe(false);
});
