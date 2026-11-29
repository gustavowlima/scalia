# Bug Fix: a fresh edge never starts Caddy, so no domain is served or certified

- **Slug**: edge-caddy-first-config
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

With no admin socket, applyCaddyConfig validates the config and starts scalia-caddy.service instead of failing the reload.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/agent/src/exec/caddy.ts` | modified | validate + systemctl start when Caddy is not running |
| `apps/agent/test/caddy-operation.test.ts` | added test | first config starts the unit |

## Local Verification

- `bun test` in apps/agent: 387 pass. On OrbStack, the edge serves after its first config (e2e run).

## Deviations from Assessment

None.

## Follow-ups

- None.
