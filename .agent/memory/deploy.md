# deploy
keywords: deploy, release, rollback, replica, operation, plan, retention, phase
status: active
updated: 2026-11-27

## current

- `plan` in `apps/api/src/deploy/plan.ts` is pure and deterministic: every create comes before every remove.
- The operation engine in `apps/api/src/deploy/operation.ts` (`runOnce`, `resume`) runs the forward steps `scaleNew`, `awaitHealth`, `shiftTraffic`, plus `rollback`. Each step is keyed and each phase change is stored, so a restart does not repeat a finished step (RNF-32).
- Phases come from `DeployPhase` in `packages/domain/src/states.ts`.
- `keepReleases` in `apps/api/src/deploy/release.ts` keeps the newest releases and never drops the live one or one a running operation references. `rollbackTarget` picks the rollback target.
- `operation.ts` is plain TypeScript without Effect (its header says so), while ADR-003 says Effect everywhere. Not decided here.

## avoid

- Do not repeat a finished step when an operation resumes.
- Do not delete a release that a running operation still references.
- Do not deploy by tag; the release records a digest (ADR-035).
