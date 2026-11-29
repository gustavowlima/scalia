# Bug Assessment: the edge routes to replicas of old releases

- **Slug**: edge-stale-upstreams
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation, T083/T074 scenarios)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

After eight deploys of one exposed service on the OrbStack cluster (two workers, one edge), the edge's Caddy route for
app.scalia-e2e.test had 12 upstreams: the 2 running replicas of the live release 8, plus 10 stopped replicas of releases
1 to 7 (failed and superseded). During the switch from release 7 to 8, a client polling every 0.5 s with a 3 s timeout saw
2 timeouts out of 80 requests; Caddy logged health check timeouts for 10.96.0.2, 10.96.0.3 and 10.96.4.3, which no running
replica holds.

## Symptom

`hostTargetsOf` (apps/api/src/domains/pg-edge-store.ts) lists every replica row with an address, of every release of the
service, whatever the replica's status or the release's status. Every edge reload (shiftTraffic, a drain move, a certificate
renewal) carries them all. Addresses are reused by later replicas, so a stale entry can even point at another release's
replica. Expected: the route of a service names only its running replicas of the release that serves (the deploying release
while its traffic is being shifted, else the live release).

## Reproduction

1. Deploy an exposed service with a custom domain twice (or deploy a bad image that rolls back).
2. Read the edge config (`/var/lib/scalia-exec/caddy/config.json`): the upstreams include the replicas of the earlier
   releases, which are stopped.
3. Poll the domain during the next deploy: requests that land on a stopped upstream wait out Caddy's retries (try_duration 5 s).

## Suspected Code Paths

- `apps/api/src/domains/pg-edge-store.ts:93` `hostTargetsOf` — the join on replica and release has no status filter.
- `apps/api/src/deploy/traffic.ts` and `apps/api/src/deploy/replica-start.ts` shiftTrafficProgram — route, then stop the
  superseded replicas; no second reload, so the route must already exclude them.

## Root Cause Hypothesis

The address query was written when a service had one release; it never filtered by release or replica status. Confidence:
high (the database showed the 10 stopped rows whose addresses match the stale upstreams one for one).

## Proposed Remediation

**Preferred**: in `hostTargetsOf`, keep only replicas with status `running`; per service, take the deploying release's
running replicas when it has any (the shift moves traffic to them, and the superseded replicas stop right after), else the
live release's. The existing test "the edge source finds the replica address of the service's host after the step"
(deploy-replicas.test.ts) already expects the deploying release's replica during a shift, and stays unchanged.

**Files likely to change**: `apps/api/src/domains/pg-edge-store.ts`, `apps/api/test/pg-edge-store.test.ts`.

**Tests to add**: a service with replicas in a live, a superseded, a failed and a deploying release, some stopped: the target
names only the running replicas of the deploying release; with no deploying replica running, only the live release's.

## Risks & Considerations

- A renewal during a deploy's health step routes to the deploying replicas a little early; they passed scaleNew and run.
- A rollback after a partial shift does not reload the edges, so an edge that took the new route keeps it until the next
  reload. Separate gap: recorded in docs/debt.md.
