# Bug Assessment: a deploy longer than 30 s leaves its release deploying

- **Slug**: deploy-promotion-interrupted
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

A deploy of web/production/api took 32 s (two new replicas, the superseded one stopped on another VM). The CLI ended with
"Check that the panel is running and reachable"; the panel's operation row says `done` with all three steps, yet release 11
stayed `deploying` and release 10 stayed `live`.

## Symptom

`deploy.start` (rpc/handlers.ts) holds the RPC request while the whole operation runs, and promotes the release after
`runEngine` returns. The CLI calls it with the 30 s default timeout (apps/cli/src/rpc-call.ts DEFAULT_TIMEOUT). On timeout
the client closes the call, the server interrupts the handler fiber, the engine's promise finishes on its own, and the
promotion (or the failed mark) never runs. Expected: the operation and its release settle together, whatever the caller does,
and the CLI waits as long as an operation can take.

## Reproduction

1. A deploy whose steps take more than 30 s.
2. `scalia deploy`: the CLI reports a timeout; the operation is done; the release stays deploying.

## Suspected Code Paths

- `apps/api/src/rpc/handlers.ts` deploy.start and deploy.rollback — promote after an interruptible engine run.
- `apps/api/src/deploy/deploy-run.ts` runEngine.
- `apps/cli/src/rpc-client.ts` deploy and rollback — called with the default timeout.

## Root Cause Hypothesis

The release's settlement is a separate step after an interruptible boundary. Confidence: high (operation done, release
deploying, the CLI timed out at about 30 s).

## Proposed Remediation

**Preferred**: `runEngine` takes the settlement (promote or fail) and runs the engine and it uninterruptibly; deploy.start,
deploy.rollback and resumeOpenDeploys pass theirs. The CLI's deploy and rollback calls use the watch timeout (30 min).

**Alternatives**: deploy.start returns at once and clients follow operation.watch. Larger: the web, the CLI and many tests
read the final phase from deploy.start's reply.

**Tests to add**: a deploy whose caller is interrupted during scaleNew still ends with its release live.

## Risks & Considerations

- An uninterruptible engine cannot be cancelled by a panel shutdown mid-operation; resumeOpenDeploys already handles a panel
  that stops, and the steps have their own limits.
