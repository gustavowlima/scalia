import { expect, test } from "bun:test";
import { Effect, Exit } from "effect";
import { Headers } from "effect/http";
import type { ProcedureTag } from "@/authz/procedures";
import { buildHandlers, defaultPorts } from "@/rpc/handlers";
import { createdAtOf } from "@/rpc/release-view";
import { authenticator, seededStore } from "./support/web-rpc";

// specs/web-closing (FR-005, FR-006): deploy.start records who started it, and release.list answers the author's name,
// the time the release was made and its repository.

type AnyHandler = (payload: unknown, options: unknown) => Effect.Effect<unknown, unknown>;
const callAs = (handlers: ReturnType<typeof buildHandlers>, tag: ProcedureTag, payload: unknown) =>
  Effect.runPromiseExit(
    (handlers[tag] as unknown as AnyHandler)(payload, {
      headers: Headers.fromInput({ authorization: "Bearer tok-owner" }),
    }),
  );

test("a UUIDv7 release id gives the time it was made; another id gives none @web-closing @FR-005", () => {
  expect(createdAtOf("019ad0c6-5b40-7000-8000-000000000000")).toBe(
    new Date(0x019ad0c65b40).toISOString(),
  );
  expect(createdAtOf("rel_1")).toBeUndefined();
  expect(createdAtOf("5e1b2c3d-1111-4222-8333-444455556666")).toBeUndefined();
});

test("release.list names the person who deployed, with the time and the repository @web-closing @FR-005 @FR-006", async () => {
  const store = await seededStore();
  await store.services.put({
    id: "svc_api",
    scope: { scopeType: "project", scopeId: "prj_web" },
    envId: "env_prod",
    name: "api",
    port: 8080,
    replicas: 1,
    exposed: true,
    healthCheck: { path: "/health", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
  });
  (store as { people: unknown }).people = {
    byEmail: async () => undefined,
    byId: async (id: string) =>
      id === "usr_owner" ? { id, name: "Ana Ribeiro", email: "ana@acme.test" } : undefined,
  };
  const handlers = buildHandlers(store, { ...defaultPorts, authenticator });
  await callAs(handlers, "deploy.start", {
    serviceId: "svc_api",
    imageDigest: `sha256:${"a".repeat(64)}`,
    repository: "registry.example/api",
    idempotencyKey: "k-author",
  });
  expect((await store.releases.list("svc_api")).at(-1)?.createdBy).toBe("usr_owner");

  const listed = await callAs(handlers, "release.list", { serviceId: "svc_api" });
  expect(Exit.isSuccess(listed)).toBe(true);
  const [release] = Exit.isSuccess(listed)
    ? (listed.value as ReadonlyArray<Record<string, unknown>>)
    : [];
  expect(release?.author).toBe("Ana Ribeiro");
  expect(release?.repository).toBe("registry.example/api");
  expect(Number.isNaN(Date.parse(String(release?.createdAt)))).toBe(false);
});
