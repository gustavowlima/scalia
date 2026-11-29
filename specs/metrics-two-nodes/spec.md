# Feature Specification: replica metrics on both control nodes

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-29
**Status**: Approved (developer's standing instruction to proceed with the recommended options, 2026-11-29: "Prossiga até tudo estar 100%")
**Input**: `docs/debt.md` (VictoriaMetrics on loopback on each control node: with two panels, each writes and reads its own, and
the series are split). Also, `packaging/control/install.sh` never set `SCALIA_METRICS_URL`, so an installed panel stored none.

## Decisions

- Each control node's VictoriaMetrics listens on its address with its own basic auth (`-httpAuth.*`, read from the environment,
  password in the bundle's `cluster.env`). No vmauth.
- `SCALIA_METRICS_URL` takes a comma-separated list. The panel writes each round to every node and reads from the first that
  answers (its own node first). Each node keeps the full series; a node that was down has a gap for that time.
- Credentials in a URL (`http://user:password@host:8428`) are sent as an `Authorization` header, never as part of the URL.

## Requirements

- **FR-001**: With several URLs, a write MUST go to every node and succeed when at least one accepts it; it MUST fail with cause
  and fix when none does.
- **FR-002**: A range query MUST read from the first node that answers, in the list's order.
- **FR-003**: `install.sh` MUST set `SCALIA_METRICS_URL` to the local node, then the other one, with the credentials.

## Success Criteria

- **SC-001**: On the OrbStack HA control plane, a sample written through one panel is read through the other.

## Out of Scope

- Filling a node's gap after it was down; VictoriaLogs (the panel's logs go over OTLP with a bearer token).
