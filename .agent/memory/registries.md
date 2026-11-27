# registries
keywords: registry, image, digest, dockerhub, ghcr, ecr, gcr, acr, harbor, zot
status: active
updated: 2026-11-27

## current

- Kinds (`REGISTRY_KINDS` in `apps/api/src/registries/connection.ts`): dockerhub, ghcr, ecr, gcr, acr, harbor, custom.
- `validateRegistryConnection` is pure. It refuses IP literals: private and link-local ones always, public ones too. The replica range 10.96.0.0/12 is accepted only for `harbor` and `custom` (ADR-023).
- `imageRefAllowed` checks a pinned image (repository and digest).
- Import mode (ADR-035) is planned in `apps/api/src/registries/import.ts` (`planImageImport`): steps validate, resolve, scan, sbom, sign, publish. The scan gate is `scanFailOn` (critical, high or none), SBOM is required, and the destination is a Zot host and organization (ADR-026).
- Storage and RPC for registry connections are not written yet (T091 in `specs/001-foundation-mvp/tasks.md`); no registry procedure in `rpc/handlers.ts`.

## avoid

- Do not accept a private or link-local endpoint outside the replica range (ADR-023).
- Do not deploy from a tag; the deploy pins a digest (ADR-035).
- Do not run an unsigned third-party image (ADR-008; direct trust is phase 2 only, ADR-035).
