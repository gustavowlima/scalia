# Caddy version check: 2.11.9

Status: **checked on 2.11.9 for config validity; the runtime checks are local, not on a VM.** Decision date: 2026-11-27.

## Why this page exists

The edge Caddy image pins Caddy 2.11.9 (`images/caddy/Containerfile`, `xcaddy build v2.11.9` with `caddy-ratelimit`). The control VM's proxies use the distribution's `caddy` binary (`packaging/control/systemd/scalia-panel-proxy.service`); install 2.11.9 there. The earlier checks ran on other builds: the VM test notes Caddy 2.11.4 (the Ubuntu archive build, `apps/agent/test/vm-caddy.test.ts`), and the apt candidate on that VM is 2.6.2, which "does not run the same reload path" (`apps/agent/src/exec/caddy.ts`). Each config the repo generates is checked here with the version the image ships.

## Version used

```
$ caddy version          # /opt/homebrew/bin/caddy, developer Mac
v2.11.9 h1:bhZtcRKQOq0fuLvEgCdPYvUxXyGn9kzjG4lh2332DTE=
```

The control image installs the upstream release binary, checked against its published sha512. The app image builds Caddy 2.11.9 with `caddy-ratelimit` v0.1.0 and checks the module list in the build. Both are the same release line; the Mac build is the upstream release.

## Configs the repo generates

| Config | Where it comes from | Form |
|---|---|---|
| Panel TLS proxy | `packaging/control/panel-proxy.Caddyfile` | Caddyfile |
| Zot TLS proxy | `packaging/control/zot/zot-proxy.Caddyfile` | Caddyfile |
| Edge config | `buildCaddyConfig` in `apps/api/src/network/caddy.ts`, written by the agent (`apps/agent/src/exec/caddy.ts`) | JSON |
| VM test config | `config()` in `apps/agent/test/vm-caddy.test.ts` | JSON |

The two Caddyfiles read environment placeholders and absolute TLS paths under `/etc`. The check used a scratch copy in which those paths point to throwaway files (generated with openssl, outside the repository). The repository files were not changed for the check.

## Results

| Config | Command | Result on 2.11.9 |
|---|---|---|
| `panel-proxy.Caddyfile` | `caddy adapt --adapter caddyfile` | exit 0 |
| `panel-proxy.Caddyfile` | `caddy validate --adapter caddyfile` | `Valid configuration` |
| `zot-proxy.Caddyfile` | `caddy adapt --adapter caddyfile` | exit 0 |
| `zot-proxy.Caddyfile` | `caddy validate --adapter caddyfile` | `Valid configuration` |
| Edge JSON, built by `buildCaddyConfig` (one route with two upstreams and IP rules, one ACME http-01 challenge) | `caddy validate --config edge.json` (no adapter: JSON is native) | `Valid configuration` |
| VM test JSON (`vm-caddy.test.ts` shape, `unix//` admin socket) | `caddy validate --config vm.json` | `Valid configuration` |

Both Caddyfiles validate with the strict-SNI warning that Caddy prints when client authentication is set. It is expected: the agents send the panel name as SNI and the Host header.

`caddy adapt` is for Caddyfiles. JSON configs are validated with `caddy validate --config`; passing a JSON file to `caddy adapt` fails with a syntax error on the file, which is not a version problem.

## Runtime checks (local, echo upstream)

The proxies were run on 2.11.9 on `127.0.0.1` with throwaway certificates (CA, intermediate, server, and client certificates for `CN=vm-1234`, `CN=ci-push` and `CN=someone`) and a Python echo upstream in place of the panel and Zot. These checks cover what `validate` cannot.

| Case | Panel proxy (port 8443) | Zot proxy (port 5443) |
|---|---|---|
| Agent or CI certificate signed by the agent CA | `/agent/sync` reaches the upstream with `X-Client-Cert-Subject: CN=vm-1234`; a spoofed client header is replaced | Upstream receives the mapped `Authorization` (`ci-push` credentials); the upstream also receives the client's own `X-Client-Cert-Subject` (see findings) |
| No client certificate on `/agent/sync` | `401` from the proxy | Handshake refused (no response) |
| No client certificate on `/agent/register` | Forwarded to the upstream, empty subject | Not applicable |
| Certificate with a CN that the map does not allow | Forwarded (the panel refuses CNs other than `vm-<id>`) | `403` from the proxy |
| Client by IP address (`https://127.0.0.1:...`) | Handshake fails (no response) | Handshake fails (no response) |
| Client by name (`--resolve` to the same address) | Works | Works |

The earlier note that an IP address gets `421` on every request (`panel-proxy.md`, section 5) did not reproduce in this run: the client fails in the TLS handshake before any HTTP request. The decision still holds: the name must be used.

The Zot proxy first returned `403` even for the valid CI certificate. That was not the proxy: this Mac runs the AirPlay receiver on port 5000 (`ControlCenter`), which answers `403` to `GET /v2/`. With the echo upstream on another port the mapping was correct.

## Findings

1. **The server certificate file must hold the full chain.** The leaf alone fails verification in a client that trusts only the root. `server.crt` for `PANEL_HOST` and `ZOT_HOST` must be leaf plus intermediate. Provisioning must write it that way (see `panel-proxy.md`, section 4).
2. **The Zot proxy does not strip `X-Client-Cert-Subject`.** The panel proxy removes the client's copy and sets its own. The Zot proxy passes the client's header through. Zot does not read it, so there is no effect today. Recorded in `docs/debt.md`.
3. **The edge Caddy unit did not match the agent's file paths.** Fixed by the Quadlet service (`packaging/agent/quadlet/scalia-caddy.container`): it runs with the config agent-exec writes (`/var/lib/scalia-exec/caddy/config.json`), mounted at the same path, and agent-exec reloads it with `podman exec scalia-caddy caddy reload`. Checked on the OrbStack edge.

## Decision

- Keep **Caddy 2.11.9** on the edge image and on the control VMs. Every generated config validates on it.
- Do not use the VM's 2.11.4 or the apt 2.6.2 build for any check of the image.
- Re-run this page's checks when the pin changes.
