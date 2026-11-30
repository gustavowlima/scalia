// The panel's agent link (T028, ADR-007, ADR-009): GET /agent/sync upgrades to a WebSocket that serves AgentRpc for
// the VM named by the client certificate. The certificate is checked by the TLS terminator in front of the panel,
// which passes its subject in X-Client-Cert-Subject; the panel accepts that header only from that terminator (the
// panel listens on the private side only). A request without a valid VM subject gets 401 before any upgrade. The
// protocol's fibers live in the request's scope, which the HTTP server keeps open for the life of the socket.

import { AgentBackupFactsRpc, AgentLogsRpc, AgentMetricsRpc, AgentRpc } from "@scalia/contracts";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcServer } from "effect/rpc";
import { agentBackupFactsHandlers, agentHandlers, vmIdFromSubject } from "@/agent/rpc";
import { PanelStore } from "@/rpc/store";

export const AGENT_SYNC_PATH = "/agent/sync";

export const agentSyncRoute = HttpRouter.add(
  "GET",
  AGENT_SYNC_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const vmId = vmIdFromSubject(request.headers["x-client-cert-subject"]);
    if (vmId === undefined) return HttpServerResponse.empty({ status: 401 });
    // A decommissioned VM's certificate is revoked. The hub's revocation is in memory, so the persisted state is checked here:
    // after a restart the VM's still-valid certificate does not open the link again (bug decommission-revocation-memory).
    const store = yield* PanelStore;
    const vm = yield* Effect.promise(() => store.vms.get(vmId));
    if (vm?.state === "decommissioned") return HttpServerResponse.empty({ status: 403 });
    const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
    yield* RpcServer.make(AgentRpc.merge(AgentLogsRpc, AgentMetricsRpc, AgentBackupFactsRpc)).pipe(
      Effect.provideService(RpcServer.Protocol, protocol),
      Effect.provide(Layer.mergeAll(agentHandlers(vmId), agentBackupFactsHandlers(vmId))),
      Effect.forkScoped,
    );
    return yield* httpEffect;
  }),
);
