# Bug Fix: the Zot proxy refuses every agent pull

- **Slug**: zot-proxy-agent-cn
- **Fixed**: 2026-11-29
- **Status**: applied

| File | Change |
|---|---|
| `images/bootc/control/config/zot/zot-proxy.Caddyfile` | agent pattern `~^CN=vm-[a-z0-9-]+$`, comment updated |
| `apps/api/test/zot-proxy.test.ts` | added: issues an agent certificate with the real CA and requires the proxy pattern to match it, and not `CN=ci-push` |

Verification: `bun test test/zot-proxy.test.ts` passes; with the old pattern it fails. Not validated on a running Zot (needs a control VM).
