import { expect, test } from "bun:test";
import { Conflict, type SyncEvent } from "@scalia/contracts";
import { type Context, Effect, Fiber, Layer, Option, Stream } from "effect";
import { edgeChallengePorts } from "@/agent/edge-challenge";
import { storeVmFleet } from "@/agent/fleet";
import { AgentHub, VmRevoked } from "@/agent/hub";
import { certificateIssuerLayer, signFor } from "@/agent/issuer";
import { CertificateIssuer } from "@/agent/rpc";
import { type ChallengeEntry, type Edge, http01Presenter } from "@/domains/acme";
import { createIntermediateCa, createRootCa } from "@/pki/ca";
import { createInMemoryStore, PanelStore } from "@/rpc/store";
import { VmFleet, VmHostFailed } from "@/vms/actions";
import { unsupportedVmOperations } from "@/vms/operations";

const entry = (edgeId: string): ChallengeEntry => ({
  kind: "acme-http-01",
  edgeId,
  host: "app.example.com",
  path: `/.well-known/acme-challenge/${"T".repeat(43)}`,
  token: "T".repeat(43),
  keyAuthorization: `${"T".repeat(43)}.KEY`,
});

// Plays the agents: reads the first operation published to each VM and completes it with that VM's verdict.
type Verdict = { readonly ok: boolean; readonly cause?: string };
const answerEach = (
  hub: Context.Service.Shape<typeof AgentHub>,
  verdicts: Readonly<Record<string, Verdict>>,
) =>
  Effect.forEach(
    Object.entries(verdicts),
    ([vmId, verdict]) =>
      hub.follow(vmId, 1).pipe(
        Stream.filter((event: SyncEvent) => event.event.kind === "operation"),
        Stream.runHead,
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.die("no operation was published to the VM"),
            onSome: (event) =>
              event.event.kind === "operation"
                ? hub.complete(
                    vmId,
                    event.event.operationId,
                    verdict.ok ? { ok: true } : { ok: false, cause: verdict.cause ?? "refused" },
                  )
                : Effect.die("the first event is not an operation"),
          }),
        ),
      ),
    { discard: true },
  );

// One hub for the whole test: the issuer and the test program must see the same revocation.
const worldFor = async (store: ReturnType<typeof createInMemoryStore>) => {
  const root = await createRootCa("fleet test root");
  const intermediate = await createIntermediateCa(root, "fleet test intermediate");
  const hubLayer = AgentHub.layer;
  const issuer = certificateIssuerLayer(intermediate).pipe(
    Layer.provide(Layer.mergeAll(Layer.succeed(PanelStore, store), hubLayer)),
  );
  return Layer.mergeAll(hubLayer, issuer);
};

test("a revoked VM's stream ends with VmRevoked and its certificate is not renewed", async () => {
  const store = createInMemoryStore();
  const world = await worldFor(store);
  await Effect.runPromise(
    Effect.gen(function* () {
      const hub = yield* AgentHub;
      yield* hub.revoke("vm-1");
      const streamError = yield* Stream.runCollect(hub.follow("vm-1", 1)).pipe(Effect.flip);
      expect(streamError).toBeInstanceOf(VmRevoked);
      const issuer = yield* CertificateIssuer;
      const refusal = yield* issuer
        .renew("vm-1", "not checked: the revocation comes first")
        .pipe(Effect.flip);
      expect(refusal.cause).toContain("revoked");
    }).pipe(Effect.provide(world)),
  );
});

test("a decommissioned VM cannot renew, and signFor refuses before reading the CSR", async () => {
  const root = await createRootCa("fleet test root");
  const intermediate = await createIntermediateCa(root, "fleet test intermediate");
  const store = createInMemoryStore();
  await store.vms.put({
    id: "vm-9",
    orgId: "org-1",
    name: "vm-9",
    roles: ["worker"],
    state: "decommissioned",
  });
  const result = await Effect.runPromise(
    Effect.flip(signFor(intermediate, store, false, "vm-9", "not a key")),
  );
  expect(result.cause).toContain("decommissioned");
});

test("the fleet reads VMs and replicas from the store, writes states, and refuses the two host steps it cannot run", async () => {
  const store = createInMemoryStore();
  await store.vms.put({ id: "vm-1", orgId: "org-1", name: "a", roles: ["worker"], state: "ready" });
  await Effect.runPromise(
    Effect.gen(function* () {
      const fleet = yield* VmFleet;
      expect((yield* fleet.vms).map((vm) => vm.id)).toEqual(["vm-1"]);
      yield* fleet.setState("vm-1", "cordoned");
      expect((yield* fleet.vms)[0]?.state).toBe("cordoned");
      expect(yield* fleet.replicas).toEqual([]);
      const wipe = yield* fleet.wipeDisk("vm-1").pipe(Effect.flip);
      expect(wipe).toBeInstanceOf(VmHostFailed);
      const move = yield* fleet
        .moveReplica({
          replicaId: "r1",
          fromVmId: "vm-1",
          toVmId: "vm-2",
          imageDigest: `sha256:${"a".repeat(64)}`,
          desiredVersion: 1,
        })
        .pipe(Effect.flip);
      expect(move.fix.length).toBeGreaterThan(0);
    }).pipe(
      Effect.provide(storeVmFleet()),
      Effect.provide(
        Layer.mergeAll(Layer.succeed(PanelStore, store), AgentHub.layer, unsupportedVmOperations),
      ),
    ),
  );
  expect((await store.vms.get("vm-1"))?.state).toBe("cordoned");
});

test("the edge publisher confirms only the edges whose agent reloaded, and the presenter fails for the others", async () => {
  const edges: ReadonlyArray<Edge> = [
    { id: "edge-a", healthy: true },
    { id: "edge-b", healthy: true },
  ];
  const presented = {
    identifier: "app.example.com",
    challenge: {
      type: "http-01",
      url: "https://acme.test/chal/1",
      token: "T".repeat(43),
      status: "pending",
    },
    keyAuthorization: `${"T".repeat(43)}.KEY`,
  };
  const outcome = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* AgentHub;
        // The presenter's ports take no requirements, so the one hub of this test is given to them here.
        const ports = edgeChallengePorts({
          adminListen: "127.0.0.1:2019",
          routesOf: () => Effect.succeed([]),
          certificatesOf: () => Effect.succeed([]),
        });
        const presenter = http01Presenter({
          status: "verified",
          edges,
          accountThumbprint: "A".repeat(43),
          publish: (entries) => ports.publish(entries).pipe(Effect.provideService(AgentHub, hub)),
          withdraw: (entries) => ports.withdraw(entries).pipe(Effect.provideService(AgentHub, hub)),
        });
        const fiber = yield* Effect.forkScoped(Effect.flip(presenter.present(presented)));
        yield* answerEach(hub, {
          "edge-a": { ok: true },
          "edge-b": { ok: false, cause: "caddy refused the config" },
        });
        return yield* Fiber.join(fiber);
      }),
    ).pipe(Effect.provide(AgentHub.layer)),
  );
  expect(outcome).toBeInstanceOf(Conflict);
  expect(outcome.cause).toContain("edge-b");
  expect(outcome.cause).not.toContain("edge-a");
});

test("a reload that succeeds on every edge lets the presenter return", async () => {
  const ports = edgeChallengePorts({
    adminListen: "127.0.0.1:2019",
    routesOf: () => Effect.succeed([]),
    certificatesOf: () => Effect.succeed([]),
  });
  const confirmed = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const hub = yield* AgentHub;
        const fiber = yield* Effect.forkScoped(ports.publish([entry("edge-a"), entry("edge-b")]));
        yield* answerEach(hub, { "edge-a": { ok: true }, "edge-b": { ok: true } });
        return yield* Fiber.join(fiber);
      }),
    ).pipe(Effect.provide(AgentHub.layer)),
  );
  expect([...confirmed].sort()).toEqual(["edge-a", "edge-b"]);
});
