import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { AgentHub } from "@/agent/hub";
import { AcmeAccountStore } from "@/domains/acme-account";
import {
  autoHostFor,
  renewPlatformCertificate,
  wildcardHostFor,
} from "@/domains/platform-certificate";
import { fakeEdgeStore } from "./support/edge-fakes";

// The hub is never reached when the wildcard is kept.
const noHub = Effect.runSync(
  Effect.gen(function* () {
    return yield* AgentHub;
  }).pipe(Effect.provide(AgentHub.layer)),
);

// spec auto-subdomain: one DNS label per service under the base, so the platform's single wildcard covers every service.
test("an exposed service's automatic host is <service>-<environment>-<project>.<base>, one label of 63 characters at most", () => {
  expect(
    autoHostFor("apps.example.com", { service: "api", environment: "production", project: "web" }),
  ).toBe("api-production-web.apps.example.com");
  expect(
    autoHostFor("apps.example.com", { service: "API", environment: "Prod", project: "Web" }),
  ).toBe("api-prod-web.apps.example.com");
  expect(
    autoHostFor("apps.example.com", {
      service: "s".repeat(41),
      environment: "e".repeat(20),
      project: "p",
    }),
  ).toBeUndefined();
  expect(
    autoHostFor("apps.example.com", { service: "a_b", environment: "prod", project: "web" }),
  ).toBeUndefined();
  expect(wildcardHostFor("apps.example.com")).toBe("*.apps.example.com");
});

// spec auto-subdomain (FR-001): a wildcard with more than 30 days left is kept; no ACME account, order or DNS record is touched.
test("a stored wildcard with more than 30 days left is kept without any ACME or DNS call", async () => {
  const calls: string[] = [];
  const touched = (what: string) => Effect.sync(() => void calls.push(what));
  const outcome = await Effect.runPromise(
    renewPlatformCertificate({
      base: "apps.example.com",
      directoryUrl: "https://acme.test/dir",
      kek: new Uint8Array(32) as Uint8Array<ArrayBuffer>,
      gateway: () => touched("gateway").pipe(Effect.andThen(Effect.never)),
      provider: { setTxt: () => touched("setTxt"), removeTxt: () => touched("removeTxt") },
      resolver: { txt: () => touched("txt").pipe(Effect.as([])) },
      store: {
        get: () =>
          Effect.succeed({ version: 1, expiresAt: new Date(Date.now() + 60 * 86_400_000) }),
        save: () => touched("save"),
      },
      edges: { store: fakeEdgeStore({ orgOf: {}, vms: {}, targets: {} }), hub: noHub },
    }).pipe(
      Effect.provide(
        Layer.succeed(AcmeAccountStore, {
          load: () => touched("account").pipe(Effect.as(null)),
          saveOnce: () => Effect.succeed(true),
        }),
      ),
    ),
  );
  expect(outcome).toBe("kept");
  expect(calls).toEqual([]);
});
