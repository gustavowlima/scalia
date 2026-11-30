# Bug Assessment: the Dashboard counts an alert that its Alerts list does not show

- **Slug**: dashboard-alerts-count
- **Created**: 2026-11-29
- **Source**: T054 e2e capture `e2e-dark-dashboard.png` ("Alerts 1" in the tile, "No open alerts." under "Alerts · 1")
- **Verdict**: valid
- **Severity**: low

## Symptom
A project with a service that was never deployed shows "Alerts 1" on the Dashboard, while the Alerts list says "No open alerts."

## Suspected Code Paths
- `apps/api/src/rpc/web-procedures.ts`, `org.summary`: `alerts = services - healthy + unhealthy VMs`, so every service without a
  live release (never deployed, or its first deploy running) is an alert.
- `apps/web/src/features/dashboard/dashboard-screen.tsx`: the list shows services whose newest release failed, and no server rows.

## Root Cause Hypothesis
The two sides define "alert" differently. FR-031 and the frame (9xI28jo4cm) list problems (down, no contact, failing), and a
service with nothing running is "Nothing running", not an alert. Confidence: high.

## Proposed Remediation
`org.summary` counts services whose newest release failed, plus servers that need attention. The list adds one row for the
servers that need attention, linking to Servers, so the tile and the list agree.

**Tests to add**: `apps/api/test/dashboard-alerts.test.ts`.
