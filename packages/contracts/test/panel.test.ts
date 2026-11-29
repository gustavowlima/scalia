import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { DeployStartRequest, PanelRpc, ProjectCreateRequest, SecretSetRequest } from "@/panel";

const DIGEST = `sha256:${"a".repeat(64)}`;

describe("PanelRpc", () => {
  test("defines the expected procedure tags", () => {
    const tags = [
      "org.get",
      "project.create",
      "env.list",
      "service.update",
      "member.set",
      "apiToken.revoke",
      "deploy.start",
      "operation.watch",
      "secret.reveal",
      "vm.createRegistrationToken",
    ];
    for (const tag of tags) {
      expect(PanelRpc.requests.has(tag)).toBe(true);
    }
  });

  test("secret.set rejects a name that is not an upper snake case identifier", () => {
    const decode = Schema.decodeUnknownSync(SecretSetRequest);
    const base = { scopeType: "project", scopeId: "p1", value: "x" };
    expect(() => decode({ ...base, name: "lowercase" })).toThrow();
    expect(() => decode({ ...base, name: "DATABASE_URL" })).not.toThrow();
  });

  test("deploy.start accepts only a sha256 digest", () => {
    const decode = Schema.decodeUnknownSync(DeployStartRequest);
    expect(() => decode({ serviceId: "s1", imageDigest: "registry.example/app:latest" })).toThrow();
    expect(() => decode({ serviceId: "s1", imageDigest: "sha256:abc" })).toThrow();
    expect(() =>
      decode({ serviceId: "s1", imageDigest: DIGEST, repository: "registry.example/app" }),
    ).not.toThrow();
    // spec 003 (FR-001): a release without its repository is refused by the contract.
    expect(() => decode({ serviceId: "s1", imageDigest: DIGEST })).toThrow();
  });

  test("idempotencyKey is optional on mutations", () => {
    const decode = Schema.decodeUnknownSync(ProjectCreateRequest);
    const base = { orgId: "o1", name: "Shop", slug: "shop" };
    expect(() => decode(base)).not.toThrow();
    expect(() => decode({ ...base, idempotencyKey: "req-1" })).not.toThrow();
  });
});
