# Feature Specification: an automatic subdomain with TLS for every exposed service

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-29
**Status**: Approved (developer's standing instruction to proceed alone, 2026-11-29; DNS provider: Cloudflare)
**Input**: FR-030 (spec 001): every exposed service gets an automatic subdomain with valid TLS. T043 had the DNS-01 flow and the
edge delivery as code nobody called, and no DNS provider. The developer chose Cloudflare.

## Decisions

- The subdomain of a service is `<service>-<environment>-<project slug>.<base>`, one DNS label, so one wildcard certificate
  `*.<base>` covers every service (ADR-025; Let's Encrypt limits make per-service certificates a poor fit). A name longer than
  63 characters gets no automatic subdomain; a custom domain still works.
- The wildcard is issued by the panel's ACME account through DNS-01, with its TXT record written through the Cloudflare API.
  The token needs only Zone: DNS: Edit on the base domain's zone; it is read from a file and stays in the panel.
- The operator points `*.<base>` at the edges (a wildcard A record). The panel does not manage A records.

## User Scenarios & Testing

### User Story 1 - A deployed exposed service answers on its automatic subdomain (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the panel runs with a base domain and a Cloudflare token, **When** it starts, **Then** it issues `*.<base>` (if absent or
   within 30 days of expiry) and installs it on every reachable edge.
2. **Given** an exposed service, **When** a deploy routes its traffic, **Then** the service has an `auto` domain
   `<service>-<environment>-<project>.<base>`, and the edges route it to the service's replicas with the wildcard certificate.
3. **Given** the panel has no base domain or no token, **Then** nothing is issued and no automatic subdomain is created.

## Requirements

- **FR-001**: When `SCALIA_BASE_DOMAIN` and `SCALIA_CLOUDFLARE_TOKEN_FILE` are set, the system MUST issue `*.<base>` through DNS-01 at
  start and renew it when 30 days or less remain, checking every 12 hours.
- **FR-002**: The certificate MUST be stored sealed under the KEK, and saved only after every reachable edge installed it.
- **FR-003**: When a deploy routes an exposed service's traffic, the system MUST ensure its `auto` domain row exists, and every edge
  config MUST load the wildcard pair once it is stored.
- **FR-004**: A refusal (DNS provider, ACME, an edge) MUST be logged with its cause and fix; the next round tries again.

## Success Criteria

- **SC-001**: On the OrbStack cluster, with Pebble and a stand-in for the Cloudflare API, a deployed exposed service answers on
  `https://<service>-<environment>-<project>.<base>` with the issued wildcard certificate.

## Out of Scope

- Managing the wildcard A record; a DNS provider other than Cloudflare; automatic subdomains for preview environments' names.
