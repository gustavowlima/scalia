# Feature Specification: closing the web front end (002-web, T054 leftovers)

**Feature Branch**: `feat/foundation-mvp`
**Created**: 2026-11-29
**Status**: Approved (developer's standing instruction, 2026-11-29: 'feche 100% o front-end')
**Input**: `specs/002-web/fidelity.md`, "O que falta": the frames show behavior and data the web did not have.

## Decisions

- **New service (S06, frame `mjDSueiRFU`)** is a page at `/p/$project/e/$env/new-service`, not under `/s/`, so a service named
  `new` keeps its URL. It reuses `service.create` (no new procedure). The frame's "Timeout" is the health check's timeout. The
  resource classes shown are the frame's three: Small, Medium and Custom (the API also has nano, micro and large; they stay
  reachable from the CLI).
- **Project "Deploy" (S05, frame `voQ3RaajeS`)**: the header button opens a dialog. The person picks a service of the environment
  chosen in the header switch, then the same deploy-by-digest form as the service page (`deploy.start`). On success the screen
  goes to that service, where the phases are shown. No new procedure.
- **Release time and author (S08)**: the release row already stores `created_at`. The author is not stored: a nullable
  `created_by` column (user id) is added, written by `deploy.start`, and `release.list` answers the person's name. Releases made
  before the column have no author, and the screen leaves it out.
- **Metrics per replica (S09)**: `MetricPoint.replica` already exists and the service query already splits by replica. The
  CPU and memory cards draw one line per replica, and a legend under the cards names them ("replica 01").
- **Metrics error text**: the server's cause and fix are full sentences, so the screen's "cause fix" reads as two sentences.

## User Scenarios & Testing

### User Story 1 - Add a service to an existing environment (Priority: P1)

A deployer opens an environment, presses "New service", names it, sets port, replicas, health check and a resource class, and
creates it. The screen opens the new service, which offers "Deploy image".

**Acceptance Scenarios**:

1. **Given** an environment, **When** a deployer opens it, **Then** the header shows "New service", which leads to the form.
2. **Given** a port outside 1 to 65535 or fewer than 1 replica, **Then** the field says so (frame text) and Create service is
   disabled.
3. **Given** a name already used in the environment, **When** the person submits, **Then** the name field shows the server's
   cause and fix (SlugTaken).
4. **Given** a viewer, **Then** "New service" is shown disabled with the role it needs (deployer).

### User Story 2 - Deploy from the project header (Priority: P2)

From the project's Overview, a deployer presses "Deploy", picks a service and an image by digest, and lands on the service's
page following the deploy.

**Acceptance Scenarios**:

1. **Given** an environment with services, **When** the person submits a valid reference, **Then** `deploy.start` is called for
   the chosen service and the screen opens that service.
2. **Given** an environment without services, **Then** the dialog says so and links to New service.
3. **Given** a viewer, **Then** Deploy is disabled with the role it needs.

### User Story 3 - Read who released what, and each replica's metrics (Priority: P3)

**Acceptance Scenarios**:

1. **Given** a release made by a person, **When** the releases tab opens, **Then** its meta reads "sha256:… · <time> · <name>".
2. **Given** a service with two replicas, **Then** the CPU and memory cards draw one line each and the legend names both.

## Requirements

- **FR-001**: The environment page MUST offer "New service" (deployer+), leading to `/p/$project/e/$env/new-service`.
- **FR-002**: The New service form MUST validate port (1 to 65535) and replicas (at least 1) on the field before the request,
  and show a server refusal on the field it names, or above the form.
- **FR-003**: The form MUST send `service.create` with the class chosen (small, medium, or custom with CPU and memory) and then
  open the new service.
- **FR-004**: The project Overview header MUST offer "Deploy" (deployer+) that deploys an image by digest to a chosen service of
  the selected environment through `deploy.start`, then opens that service.
- **FR-005**: `Release` MUST carry `createdAt` and, when known, `author` (the person's name) and `repository`, additively.
- **FR-006**: `deploy.start` MUST record the caller as the release's author.
- **FR-007**: The service metrics MUST draw one line per replica for CPU and memory, with a legend of the replicas.
- **FR-008**: The metrics store's refusals, and the fixed text of a procedure that died (`apps/api/src/rpc/defects.ts`), MUST
  be full sentences (capital letter, final period) in cause and fix.

## Out of Scope

- Volumes and the environment's Settings tab; nano, micro and large classes on the web form; a requests-per-second and p95
  series (the metrics store has no request series yet, C-08).
