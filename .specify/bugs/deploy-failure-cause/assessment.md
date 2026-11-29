# Bug Assessment: a rolled-back deploy always blames the health check

- **Slug**: deploy-failure-cause
- **Created**: 2026-11-29
- **Source**: pasted text (OrbStack multi-machine validation)
- **Verdict**: valid
- **Severity**: medium

## Report (verbatim or summarized)

`scalia deploy` of an unsigned image ended "rolled_back (pending)" and printed "The new release did not pass its health
check". The operation row recorded the real cause: "Step scaleNew failed: … no signature … verifies against an
organization key", with its fix. The operator was sent to the replica logs, which were empty.

## Symptom

The CLI's `rolledBack` (apps/cli/src/commands/deploy.ts) prints a fixed health-check sentence. `operation.watch` events
(packages/contracts OperationEvent) carry no cause, so no client can show the recorded one. Expected: the CLI prints the cause
and fix the panel recorded.

## Reproduction

1. Deploy an image with no organization signature.
2. The CLI blames the health check; the operation's error names the signature.

## Suspected Code Paths

- `packages/contracts/src/panel.ts` OperationEvent; `apps/api/src/rpc/operation-watch.ts`; `apps/cli/src/commands/deploy.ts`.

## Root Cause Hypothesis

The wire event was cut to phase and step; the CLI filled the gap with a guess. Confidence: high.

## Proposed Remediation

**Preferred**: OperationEvent gets an optional `error` (cause, fix); the watch sends the stored one; the CLI's follow passes
it to onPhase and `rolledBack` prints it, with general advice only when the panel recorded none.

**Tests to add**: the watch event carries the error; the deploy command prints it and no longer says "health check".

## Risks & Considerations

- The field is optional: older panels and the web keep working.
