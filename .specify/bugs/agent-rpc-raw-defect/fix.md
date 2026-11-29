# Bug Fix: a defect in the agent RPC reaches the VM with its raw text

- **Slug**: agent-rpc-raw-defect
- **Fixed**: 2026-11-29
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

The AgentRpc, AgentLogsRpc and AgentMetricsRpc handler objects go through `guardDefects`, like the panel's procedures.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `apps/api/src/agent/rpc.ts` | modified | the three handler objects wrapped |
| `apps/api/test/agent-metrics.test.ts` | added test | a store that dies: the VM gets the fixed text |

## Local Verification

- The test failed before the fix (no fixed text), passes after; the agent RPC tests pass.
