// The HTTP-01 publisher for edges (ADR-025): the challenge entries of each edge become one caddy.reload sent through
// that edge's agent transport. An edge counts as serving the token only when its agent reports the reload as done, so
// the presenter (domains/acme.ts) waits for every planned edge before the ACME server is asked to check.
// The edge's routes and certificate pairs come from the caller: caddy.reload replaces the whole config, so a publisher that
// guessed them would drop live hosts and live certificates. Without a route source the publisher refuses, and nothing is reloaded.
import { Conflict } from "@scalia/contracts";
import { Effect } from "effect";
import type { AgentHub } from "@/agent/hub";
import { makeAgentTransport } from "@/agent/transport";
import type { ChallengeEntry } from "@/domains/acme";
import {
  buildCaddyConfig,
  type CaddyConfig,
  type CertificateFiles,
  type EdgeConfigInput,
  type EdgeRoute,
} from "@/network/caddy";

export type EdgePublisherOptions = {
  readonly adminListen: string;
  // The live routes of one edge, as the edge's config has them. Fails when the caller cannot produce them.
  readonly routesOf: (edgeId: string) => Effect.Effect<ReadonlyArray<EdgeRoute>, Conflict>;
  // The certificate pairs the edge already holds, as its config loads them. A reload without them drops every certificate.
  readonly certificatesOf: (
    edgeId: string,
  ) => Effect.Effect<ReadonlyArray<CertificateFiles>, Conflict>;
};

// The config of one edge as an Effect, shared by the challenge publisher and the certificate install (edge-routes.ts).
// buildCaddyConfig throws a ValidationError on a bad route; that is the edge's Conflict, with the route to fix.
export const edgeConfig = (input: EdgeConfigInput): Effect.Effect<CaddyConfig, Conflict> =>
  Effect.try({
    try: () => buildCaddyConfig(input),
    catch: () =>
      new Conflict({
        cause: `the edge ${input.edgeId} config is invalid`,
        fix: "Fix the route of the host named in the edge's config, then retry",
      }),
  });

// One caddy.reload per edge, carrying that edge's entries (none on withdraw). Returns the ids of the edges whose
// agent reported the reload as done; a refused reload is left out, so the presenter names that edge as not serving.
const reloadEdges =
  (options: EdgePublisherOptions) =>
  (
    edgeIds: ReadonlyArray<string>,
    entries: ReadonlyArray<ChallengeEntry>,
  ): Effect.Effect<ReadonlyArray<string>, Conflict, AgentHub> =>
    Effect.forEach(
      edgeIds,
      (edgeId) =>
        Effect.gen(function* () {
          const routes = yield* options.routesOf(edgeId);
          const certificates = yield* options.certificatesOf(edgeId);
          const config = yield* edgeConfig({
            edgeId,
            adminListen: options.adminListen,
            routes,
            challenges: entries,
            certificates,
          });
          const send = yield* makeAgentTransport(edgeId);
          const reply = yield* send({ op: "caddy.reload", config });
          return reply.ok ? [edgeId] : [];
        }),
      { concurrency: "unbounded" },
    ).pipe(Effect.map((confirmed) => confirmed.flat()));

// The two ports the HTTP-01 presenter takes. publish names the edges that confirmed; withdraw reloads without the
// challenge routes and reports nothing (a stale route is harmless, so a failed withdraw is logged by the presenter's caller).
export const edgeChallengePorts = (options: EdgePublisherOptions) => {
  const reload = reloadEdges(options);
  const edgesOf = (entries: ReadonlyArray<ChallengeEntry>) => [
    ...new Set(entries.map((e) => e.edgeId)),
  ];
  return {
    publish: (entries: ReadonlyArray<ChallengeEntry>) => reload(edgesOf(entries), entries),
    withdraw: (entries: ReadonlyArray<ChallengeEntry>) =>
      reload(edgesOf(entries), []).pipe(Effect.asVoid),
  };
};
