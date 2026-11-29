# Panel TLS proxy and agent registration

Status: **in the control image; the agent link is wired end to end in code; not yet run on a control VM.** The proxy config is `images/bootc/control/config/panel-proxy.Caddyfile`, and its unit is `images/bootc/control/config/systemd/scalia-panel-proxy.service`. The Containerfile copies both and enables the unit. The `panel-proxy` user is in `images/bootc/common/sysusers.d/scalia.conf`. Related: [processes.md](processes.md) (variables and start order), [install.md](install.md) (where this fits), [runbook-vm.md](runbook-vm.md) (enrollment), [caddy-version.md](caddy-version.md) (the Caddy 2.11.9 checks).

## 1. Problem

The agent's link (`GET /agent/sync`) must prove which VM is calling. ADR-007 and ADR-022 say the agent authenticates with the certificate of its VM, issued by the agent CA for 24 hours (`CN=vm-<id>`, `apps/api/src/pki/ca.ts`). The panel can check that certificate only if it can read the peer certificate of the request. Bun does not expose it (`apps/api/src/index.ts`). So a proxy must do the check, and the panel must trust the header it sets and nothing else (`apps/api/src/agent/route.ts`, `vmIdFromSubject` in `apps/api/src/agent/rpc.ts`).

## 2. Decision

1. **A Caddy proxy terminates TLS** on the control VM's WireGuard address, port `8443`. The panel listens on `127.0.0.1:8080` only, so nothing reaches it except through the proxy.
2. **Client certificates are verified** against the agent CA chain (`trust_pool`). The chain file holds the intermediate and the root certificates, both public. No key is in it.
3. **The client's own `X-Client-Cert-Subject` header is removed** from every request. The proxy then sets the header from the verified certificate's subject. A certificate that fails verification never gets to the header, because the handshake fails.
4. **`/agent/sync` needs a verified certificate.** Without one, the proxy answers `401` and the panel is never called.
5. **`/agent/register` needs no certificate.** This is the one non-mTLS path, and it is needed. A VM has no certificate before it registers: registration is what gets it one (`apps/agent/src/net/registration.ts`). The protection on that path is the registration token: single use, valid at most 24 hours, stored as a hash, and checked by the panel (`apps/api/src/agent/register.ts`, `apps/api/src/vms/registration.ts`). The path returns a certificate only with a valid token.
6. **All other paths are forwarded** to the panel with the same header rules. The edge decides which hostnames reach this proxy; the proxy does not decide who is a user.

### Why this and not the alternatives

- **A second port without mTLS for registration.** The agent has one base URL (`SCALIA_PANEL_URL`), and a second port would be a second address to configure, monitor and firewall. The path split in one listener gives the same result with one address.
- **Issue the VM certificate out of band, then require mTLS everywhere.** That moves a step into provisioning that the ADRs do not describe, and it leaves the token with no link to the certificate. The registration path already does the signing (`issuer.renew`), so this would duplicate it.
- **Let the panel check the certificate itself.** Not possible with Bun (see section 1).

### Why `verify_if_given`

Caddy's `require_and_verify` would refuse `/agent/register` from a VM with no certificate. `verify_if_given` accepts a connection with no certificate, and still refuses at the handshake any certificate that is presented and not signed by the agent CA. Both behaviours were checked (section 5).

### Name, not IP: `PANEL_HOST` and `ZOT_HOST`

Decision: the site address of both proxies is a **name** (`PANEL_HOST` for the panel proxy, `ZOT_HOST` for the Zot proxy), never the WireGuard IP.

- The agents use the same name in `SCALIA_PANEL_URL` (`https://<PANEL_HOST>:8443`). The mesh resolves it to the WireGuard address. Clients in the image address Zot by the name in the image reference (`ZOT_HOST:5443`).
- TLS sends the name in SNI only for a name. With an IP address, the client's handshake does not carry a name for Caddy to match against the certificate, and the site does not serve the request.
- What was observed on Caddy 2.11.9 (section 5): a client that addresses the proxy by IP fails in the TLS handshake for both proxies; a client that addresses it by name, with the same certificate, is served. An earlier run recorded `421` on every request for an IP site. That did not reproduce in the latest run, so the reason for the decision is the handshake, not the `421`.
- The certificate's subject alternative name must be the name. `PANEL_HOST` and `ZOT_HOST` are the names the certificate is issued for.

### Other settings, and why

- **`auto_https disable_redirects`.** Without it, Caddy opens a listener on port 80 for the redirect. The unit has no capability to bind port 80, so the proxy would not start.
- **Access logs go to stderr** (journald). Caddy does not log handshake refusals at its default level. A refused handshake shows only as the absence of a request in the access log, and in the panel log as nothing. Watch the connection count at the proxy if you need to see refusals.
- **Port 8443** is the default of the agent's `SCALIA_PANEL_URL` in its docs and in `apps/agent/src/main.ts`. The app image's `agent.env.tmpl` names it too.
- **`https` only.** The agent refuses `http:` and `ws:` panel URLs (`apps/agent/src/main.ts`, `loadConfig`), so the registration token never travels in clear.

## 3. Registration flow

1. **Token.** An operator calls `vm.createRegistrationToken` with a role and an expiry of at most 24 hours. The token is shown once. The panel stores only its hash.
2. **Keys on the VM.** `agent-exec` creates the VM's WireGuard key, a P-256 delivery key and the ECDSA identity key (CSR), and seals the private keys on the VM. The agent probes the hardware and the OS image digest. Only public parts leave the VM.
3. **Request.** `agent-net` sends `POST <SCALIA_PANEL_URL>/agent/register` (`https://<PANEL_HOST>:8443/agent/register`) with `token`, `csrPublicKeyPem`, `osDigest`, `hardware`, `deliveryPublicKey` and `wireguardPublicKey`. No client certificate.
4. **Proxy.** No certificate is required on this path. The request is forwarded, with an empty `X-Client-Cert-Subject`.
5. **Panel.** It matches the token against the stored hashes, and refuses with `401` if the token is unknown, used or expired. It signs the CSR with the intermediate CA (24-hour certificate, `CN=vm-<new id>`). Then it claims the token: one insert into the `registration_claim` table, keyed by the token hash, `ON CONFLICT DO NOTHING`, so a second registration with the same token loses even when they race (`apps/api/src/agent/registration-claims.ts`). It creates the VM record and answers `{vmId, certificatePem, panelVersion}`. The claim happens after signing, so a refused CSR leaves the token usable.
6. **Agent.** It writes `identity.json` atomically (`vmId`, `certificatePem`, `panelVersion`; no key). The token is not kept. It retries with backoff on any refusal (1 s to 60 s).
7. **Link.** `wss://<PANEL_HOST>:8443/agent/sync`, with the VM's certificate from `identity.json` and the key that `agent-exec` opens for the TLS handshake (`apps/agent/src/net/identity.ts`). The proxy verifies the certificate, sets `X-Client-Cert-Subject: CN=vm-<id>`, and forwards. The panel serves the agent's RPC for that VM.

Until step 7 is complete, the VM has no link, and the apps run on the last saved state.

## 4. Open points

- **The panel's server certificate has no source.** The agent trusts the panel's certificate through the VM's system trust store. The ADRs do not say which CA issues the certificate for `PANEL_HOST`. Decide it before the first VM is enrolled (the Zot proxy has the same question for `ZOT_HOST`).
- **The server certificate file must hold the full chain.** The file the proxy reads (`/etc/panel-proxy/tls/server.crt`, and the Zot equivalent) must contain the leaf and the intermediate. A leaf alone fails verification in a client that trusts only the root (section 5). Provisioning must write the chain.
- **The agent CA key is not sealed yet** (T020). The intermediate key is read from a file (`SCALIA_AGENT_CA_KEY`).
- **The proxy is not tested on a control VM.** The checks below ran on the developer's Mac with an echo upstream, not with the panel or an agent.

## 5. Test run

Done on the developer's Mac with Caddy v2.11.9 (`caddy version`), the version pinned in the control image. Throwaway CA, intermediate, server certificate and agent certificates were generated in a scratch directory, not in the repository. The upstream was an echo server that prints the path, the `Authorization` and the `X-Client-Cert-Subject` header it receives, not the real panel (there is no Postgres here).

| Case | Result |
|---|---|
| `caddy validate` and `caddy adapt` of the config (with `PANEL_HOST`, `WG_IP` set) | Valid |
| `/agent/sync` with no certificate | `401` from the proxy; upstream not called |
| `/agent/register` with no certificate | Forwarded; upstream got an empty subject |
| Certificate from another CA, with a `CN=vm-...` subject | Refused in the handshake; upstream not called |
| Valid agent certificate (`CN=vm-1234`), client also sends `X-Client-Cert-Subject: CN=vm-spoof` | Upstream got only `CN=vm-1234` |
| Certificate signed by the agent CA with another CN | Forwarded with that CN; the panel refuses any CN that is not `vm-<id>` |
| Server certificate file with the leaf only | Client verification fails (`unable to verify the first certificate`). Fixed by the full chain |
| Other path (`/rpc`) | Forwarded |
| Site addressed by IP | Handshake fails for every client tried; the name works (section 2) |
| Start without `auto_https disable_redirects` | Fails: cannot bind port 80 as a non-root user (earlier run) |

The Zot proxy (`images/bootc/control/config/zot/zot-proxy.Caddyfile`, port 5443) was run the same way: the CI certificate gets its `Authorization` replaced with the mapped credentials, a certificate outside the allow-list gets `403`, and the handshake refuses a client with no certificate. Details, and the `403` that a local service on port 5000 caused in the first try, are in [caddy-version.md](caddy-version.md).

These checks are the reason for the settings in section 2. They do not replace an end-to-end test on a control VM with the real panel and an agent.
