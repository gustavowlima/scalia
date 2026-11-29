import { expect, test } from "bun:test";
import type { SyncEvent } from "@scalia/contracts";
import { Effect, Layer } from "effect";
import { AgentHub } from "@/agent/hub";
import { routeServiceTraffic } from "@/deploy/traffic";
import { EdgeStore, type EdgeVm, type HostTarget } from "@/domains/edge-routes";
import { createInMemoryStore, PanelStore } from "@/rpc/store";
import { answerEdges, type EdgeVerdict, fakeEdgeStore } from "./support/edge-fakes";

// Bug (assessed 2026-11-28, sc004 run): the deploy's shiftTraffic step was refused for every exposed service, so no exposed
// service could deploy. An exposed service's custom domains are routed to its replicas: each domain's edges get one caddy.reload
// with the routes of the organization, and a refusal of any reload fails the step with its cause.
const ORG = "org-1";
const HOST = "shop.example.com";
const SERVICE = "svc-1";
const edge: EdgeVm = {
  id: "edge-1",
  name: "edge-1",
  roles: ["edge"],
  state: "ready",
  lastSeenAt: Date.now(),
  deliveryPublicKey: null,
};
const target: HostTarget = {
  host: HOST,
  serviceId: SERVICE,
  port: 8080,
  health: { path: "/healthz", intervalSeconds: 5, timeoutSeconds: 2, threshold: 3 },
  ips: ["10.96.0.36"],
};

const route = async (
  verdicts: Readonly<Record<string, EdgeVerdict>>,
  vms: ReadonlyArray<EdgeVm>,
) => {
  const store = createInMemoryStore();
  await store.domains.insert({
    id: "dom-1",
    serviceId: SERVICE,
    host: HOST,
    kind: "custom",
    status: "active",
    verificationToken: "token",
    expectedTxt: "expected",
  });
  const asked: Array<SyncEvent["event"]> = [];
  const edges = fakeEdgeStore({
    orgOf: { [HOST]: ORG },
    vms: { [ORG]: vms },
    targets: { [ORG]: [target] },
  });
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* AgentHub;
        yield* Effect.forkScoped(answerEdges(hub, verdicts, asked));
        const outcome = yield* routeServiceTraffic(SERVICE).pipe(Effect.result);
        return { outcome, asked };
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            AgentHub.layer,
            Layer.succeed(PanelStore, store),
            Layer.succeed(EdgeStore, edges),
          ),
        ),
      ),
    ),
  );
};

test("an exposed domain is routed: its edge gets one reload that names the host and the replica address", async () => {
  const { outcome, asked } = await route({ "edge-1": { ok: true } }, [edge]);
  expect(outcome._tag).toBe("Success");
  const reload = asked.find(
    (event) => event.kind === "operation" && event.operation.op === "caddy.reload",
  );
  expect(reload).toBeDefined();
  const text = JSON.stringify(reload);
  expect(text).toContain(HOST);
  expect(text).toContain("10.96.0.36");
});

test("an edge that refuses the reload fails the step with the edge's cause", async () => {
  const { outcome } = await route({ "edge-1": { ok: false, cause: "config rejected" } }, [edge]);
  expect(outcome._tag).toBe("Failure");
  if (outcome._tag === "Failure") expect(outcome.failure.cause).toContain("config rejected");
});

test("no edge VM ready fails the step, naming why", async () => {
  const { outcome } = await route({}, []);
  expect(outcome._tag).toBe("Failure");
  if (outcome._tag === "Failure") expect(outcome.failure.cause.length).toBeGreaterThan(0);
});
