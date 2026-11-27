# cli
keywords: cli, scalia, token, command, rpc-client, login
status: active
updated: 2026-11-27

## current

- Command groups in `apps/cli/src/commands`: access, confirm, data, deploy, domain, observe, secret, validate, vm. Entry is `apps/cli/src/main.ts`.
- Calls go through `PanelRpc` from `@scalia/contracts` (`apps/cli/src/rpc-client.ts`, `client.ts`).
- The `login` command in `main.ts` is a stub: it returns `notConnected` (ADR-036 device flow not wired yet).
- The panel token is stored in the CLI config file with mode 0600 inside a 0700 directory (`apps/cli/src/config.ts`).
- Refusals name the cause and the fix (`rpc-client.ts` header).

## avoid

- Do not call VMs from the CLI; the panel RPC is the only client.
- Do not print a token again after creation; the panel returns it only once (`client.ts`).
