// The traffic step of a deploy for an exposed service (shiftTraffic): the service's custom domains are routed to its replicas.
// The edge routes are the renewal's (domains/edge-routes.ts): an edge's whole config is replaced by one caddy.reload, so each
// domain's edges get a reload carrying the routes of every routed host of the organization. A refusal of any reload fails the step.
import { Conflict } from "@scalia/contracts";
import { Effect } from "effect";
import { edgeConfig } from "@/agent/edge-challenge";
import type { AgentHub } from "@/agent/hub";
import { makeAgentTransport } from "@/agent/transport";
import {
  certificateFilesFor,
  EDGE_ADMIN_LISTEN,
  EdgeStore,
  planEdges,
} from "@/domains/edge-routes";
import { PanelStore } from "@/rpc/store";

export const routeServiceTraffic = (
  serviceId: string,
): Effect.Effect<void, Conflict, PanelStore | EdgeStore | AgentHub> =>
  Effect.gen(function* () {
    const store = yield* PanelStore;
    // An exposed service has its automatic host (spec auto-subdomain): recorded before the domains are read, so it is routed.
    yield* (yield* EdgeStore).ensureAutoHost(serviceId);
    const domains = yield* Effect.promise(() => store.domains.list(serviceId));
    for (const domain of domains) {
      const plan = yield* planEdges(domain.host);
      for (const edge of plan.edges) {
        const send = yield* makeAgentTransport(edge.id);
        const config = yield* edgeConfig({
          edgeId: edge.id,
          adminListen: EDGE_ADMIN_LISTEN,
          routes: plan.routes,
          challenges: [],
          certificates: certificateFilesFor(plan.certificates),
        });
        const answer = yield* send({ op: "caddy.reload", config });
        if (!answer.ok)
          return yield* Effect.fail(
            new Conflict({
              cause: `caddy reload of ${edge.id} for ${domain.host} was refused: ${answer.cause}`,
              fix: "Check the edge VM named above and the routes of its service, then deploy again",
            }),
          );
      }
    }
  });
