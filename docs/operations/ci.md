# CI: image builds without Docker

Status: **decided; the workflow is not yet run on GitHub.** Decision date: 2026-11-27. Workflows: `.github/workflows/ci.yml` and `.github/workflows/postgres-image.yml`.

## Decision

The project builds images with Podman tools only, with no Docker daemon and no Docker socket. `postgres-image.yml` used `docker/setup-buildx-action` and `docker/build-push-action`, which build through Docker's BuildKit. It now uses Buildah, the builder under Podman:

| Step | Before | Now |
|---|---|---|
| Build | `docker/build-push-action@v6` (BuildKit) | `redhat-actions/buildah-build` (runs buildah; falls back to `podman build`) |
| Login | `docker/login-action@v3` | `redhat-actions/podman-login` |
| Push | part of `build-push-action` | `redhat-actions/push-to-registry`, which returns the digest |
| Sign | `cosign sign` by digest | unchanged: `cosign sign` by digest, `--registry-referrers-mode oci-1-1` |
| Verify | `cosign verify` by digest | unchanged |

Why this one:

- The build and the push run with the tools the platform uses (Buildah and Podman, ADR-020), so the CI build and an operator's local build use the same builder.
- GitHub's Ubuntu images include buildah (the action's README says so), so no install step is needed.
- The digest comes from the push action's `digest` output. The signature is still made on the digest, never on a tag.
- `redhat-actions/*` is maintained by Red Hat, which also maintains Buildah and Podman. Each action is pinned to a commit.

Rejected alternatives:

- Keep `docker/build-push-action`: it needs the Docker engine on the runner, which the rule forbids.
- Run buildah from a container image (`buildah-image` input, for example `quay.io/buildah/stable`): needs a Podman container run inside the job and adds an image pin to maintain. Not needed while the runner's buildah is enough.
- Write the buildah and podman commands by hand in `run:` steps: fewer third-party actions, but more shell to review. Revisit if the actions stop being maintained.

## Pinned actions

Each pin is the commit of the release shown. The release was checked on 2026-11-27 with the GitHub API (`releases/latest`), and the commit with `commits/<tag>`.

| Action | Release | Commit |
|---|---|---|
| `actions/checkout` | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `oven-sh/setup-bun` | v2.2.0 | `0c5077e51419868618aeaa5fe8019c62421857d6` |
| `sigstore/cosign-installer` | v4.1.4 (installs cosign `v3.1.6`, as before) | `881c63bd87e38389154debd8331404ce7ca8a3ab` |
| `redhat-actions/buildah-build` | v3.1.0 | `719e3c40d8af9790c23eca13f7daa339f2867034` |
| `redhat-actions/push-to-registry` | v3.0.0 | `94ade333c38ecc0e60e94785125d9a52ca423b37` |
| `redhat-actions/podman-login` | v2.0 | `50c2d9a331bb67c8fdab99b86455fad05e2e3252` |

`ci.yml` moved from `actions/checkout@v5` to v7.0.1, a major version. The `persist-credentials` input both workflows use exists in v7.0.1's `action.yml`. If the next run shows a checkout problem, pin the last v5 commit instead.

## What is lost

The Docker build also produced BuildKit provenance (`provenance: mode=max`) and an SBOM attestation (`sbom: true`). Buildah does not produce those attestations in this workflow. The image is still signed by digest, and the signature is still verified. Adding a signed SBOM and provenance with `cosign attest` is recorded in `docs/debt.md`.

## Tests with a database (spec 005)

Status: **run on GitHub (2026-12-01), green.** The `ci` job of `.github/workflows/ci.yml` has a Postgres service (the image of `images/postgres`'s base, by digest, database
`scalia_test`) and `SCALIA_DB_URL` in its environment, so the `skipIf(!hasDb)` tests run in CI. Without the service 150 of them were skipped. The suite does not create
the schema: on an empty database 10 tests fail, so the job runs `bun run --cwd apps/api db:migrate` before the tests (`specs/005-database-backup-reliability/baseline.txt`).
Checked locally with the same steps on a fresh database: `bun run test` exits 0 (1403 pass and 38 skip at the root, 337 pass in `apps/web`). The GitHub run confirmed the service starts in time and that `ubuntu-latest` reaches it on `127.0.0.1:5432`.

`bunfig.toml` ignores `repos/**`: the read-only Effect clone is outside git and Biome, and `bun test` was running its 700 tests from a checkout that has it (CI does not).

## Backup reliability against the real tools (spec 005)

Status: **run on GitHub (2026-12-01), green, and by hand on the Magalu test VM.** The job `pgbackrest-integration` of `ci.yml` runs
`tests/integration/support/pgbackrest-env.sh` (rootful Podman set up as agent-exec expects, a local SeaweedFS with a throwaway TLS certificate, the Scalia Postgres image
with that certificate's CA, held by digest in a local registry) and then `tests/integration/backup-reliability.test.ts` and
`apps/agent/test/vm-database-restore.test.ts`, as root. The Magalu test VM (Ubuntu 24.04, Podman 4.9.3, AppArmor on) ran the same script and the same two files:
6 tests pass (the five scenes and the PITR) in about 15 minutes. On GitHub (`ubuntu-latest`, Podman 5.7, AppArmor on) the same 6 tests pass, about 15 minutes in all, inside the 45 minute limit. The runner's sudo ignores `--preserve-env` and `-E`,
so the step hands the `SCALIA_*` settings to `env` by name, and it fails if any test is skipped (the first run was green with all 6 skipped).

## Open before the first run

- `images/cosign.pub` does not exist in the repository. The verify step reads it, so the step fails until the key ceremony commits the public key (T065). The private key must be in the repository secrets `COSIGN_PRIVATE_KEY` and `COSIGN_PASSWORD`. Nothing in this change creates or stores a key.
- The workflow has not run on GitHub. Check: the build (buildah present on the runner), the push (GHCR accepts the lowercase name), and the digest output.
- `images/postgres/Containerfile` has a `# syntax=docker/dockerfile:1` line. Buildah accepts it as a comment, and the file uses no BuildKit-only instructions (no `RUN --mount`, no `--secret`), which was checked by reading the file.

## Image import (T092)

Status: **written; the workflow has not run on GitHub, and the key ceremony is not done.** Decision date: 2026-11-28. Workflow: `.github/workflows/import-image.yml`. Script: `tools/import-image/` (`bun run tools/import-image/src/main.ts <reference> --target <zot-host>/<org> --sbom-dir <dir>`, or `--scan-only`). It implements the import of ADR-035 (external registries, import mode).

### Flow

Two jobs, in order. Both run only on `main` (`if: github.ref == 'refs/heads/main'`) and ask for a runner with the labels `scalia-mesh` and `ephemeral`. The `ephemeral` label is a request only: a persistent runner with that label takes both jobs (manual step 6 is the control):

- **scan** (no environment, no secret): resolves the tag to a digest, refuses an image index, scans the digest with Trivy, applies the policy. Writes the digest as a job output. No registry login.
- **sign** (`needs: scan`, `environment: image-signing`): runs the same gate on the pinned digest (`<tag>@<digest>`; the tool refuses if the tag moved), writes an SBOM with Syft, logs in to Zot (after the gate, so a refused scan never logs in), checks the target tag, copies to Zot, signs the digest with cosign, verifies the signature with the trusted key.

The approval for `image-signing` therefore comes after the scan has passed. The signature is made only after the gate passes in the job that holds the key. The signing order is in `tools/import-image/src/run.ts`; the gate that refuses before any copy is in `src/pipeline.ts`.

The `if` lines are a gate in the file, and a branch can edit the file. The control that holds whatever the file says is the environment's deployment-branch rule (step 1 below): GitHub refuses the sign job's secrets on any other branch.

### Manual steps (repository owner, not possible from the repository)

1. Create the environment `image-signing` (Settings, Environments). Add **required reviewers**. Set **deployment branches** to **only `main`**. Check it afterwards: this rule is what keeps the key from a run on another branch, even when that branch edits the workflow.
2. Move the secrets `ZOT_USERNAME`, `ZOT_PASSWORD`, `COSIGN_PRIVATE_KEY` and `COSIGN_PASSWORD` into that environment. `ZOT_USERNAME` is `ci-push` and `ZOT_PASSWORD` is `ZOT_CI_PASSWORD` from the control bundle's `cluster.env` (`packaging/control/bundle.sh`). The Zot proxy asks for a client certificate without requiring one: a runner with none reaches Zot's htpasswd with this login (checked on OrbStack: push with the password, no credentials refused, an unmapped certificate 403, a VM's certificate pulls). Delete the repository-level copies, so no other workflow on any branch can read them.
3. Set the repository variable `ZOT_TARGET` (`<zot-host>/<organization>`).
4. Run the key ceremony: commit `images/cosign.pub`, then set `EXPECTED_PUBLIC_KEY_SHA256` in `tools/import-image/src/signing.ts` to the output of `sha256sum images/cosign.pub`, in the same reviewed commit. Until then every import that signs refuses (`images/cosign.pub` does not exist yet).
5. Check on the real Zot that a missing tag answers `MANIFEST_UNKNOWN` (or `NAME_UNKNOWN`) to `crane digest`. Any other answer makes the target check refuse every new import, by design.
6. Provision the runner for both jobs: a self-hosted runner in the WireGuard mesh, registered with `--ephemeral` (one job, then the runner is removed) and with the labels `scalia-mesh` and `ephemeral`. The label is set by the owner; GitHub does not add it. **The label is only a request.** GitHub does not check it, and a persistent runner that carries the label takes both jobs, so `RUNNER_TEMP` and the tool cache survive between the scan and the sign job. The `--ephemeral` registration is what makes the runner fresh per job. GitHub's `runner` context has no field that shows it (`name`, `os`, `arch`, `temp`, `tool_cache`, `debug`, `environment`), so the workflow cannot check it; the registration is the control. The runner's local `.runner` file records `ephemeral`, which a later check could read; that is not added, because its path and key layout are not verified on a real runner.
7. **Required before the first run:** turn on tag immutability in Zot for the organization. The tool reads the target tag and then copies; those two steps are not atomic, so a writer can set the tag in between, and the copy then replaces it. The tool's re-read after the copy does not catch that move, so the import would sign. Immutability is what closes the window. Check it on the real Zot: a second push to an existing tag must be refused, and check whether it also refuses a delete. With immutability on, the tool's refusal for a tag that holds another digest tells the owner to find who moved the tag in the registry's history, then restore the scanned digest with the registry's own tooling or publish under a new tag, and re-run. The tool never deletes a tag. If the Zot version cannot do it, do not run the import; the owner accepts the open window in writing in `docs/debt.md` first.

### Decisions

- **Scan policy (finding 4): CRITICAL, HIGH and UNKNOWN refuse the import, fixed or not.** This was "fixed only" before; the panel's import policy (`apps/api/src/registries/import.ts`) blocks on severity alone, so the tool now matches it. Changed test: an unfixed HIGH refuses (was: passed). UNKNOWN fails closed.
- **Image index refused (finding 5).** A tag that resolves to an image index (several platforms) is refused at resolve. Refusal was chosen over scanning every platform: it is the smaller change, and the scan and the signature then cover the same manifest.
- **Scanner ignores the checkout (finding 3).** Every tool runs in an empty directory under `RUNNER_TEMP` (`cwd/`), with its own HOME. Trivy gets `--ignorefile ""` and `--config ""`: its documented switch that turns the loading off. A path that does not exist is a fatal error in trivy, so the empty value is the only working form. Syft has no such switch (`--config ""` still reads a `.syft.yaml` from the working directory), so it gets `--config <run>/syft.yaml`, an existing empty file that replaces the lookup.
- **Scanner database pinned (finding 7).** `--db-repository ghcr.io/aquasecurity/trivy-db:2` and `--java-db-repository ghcr.io/aquasecurity/trivy-java-db:1`. The database changes daily, so it is pinned to the repository, not a digest.
- **Empty scan refused (finding 7).** The scan runs with `--list-all-pkgs`. A report with zero packages is refused: the tool cannot tell an image with no package manager from a blind scan, so it refuses. An unreadable report also refuses (it never reads as clean).
- **Tag not overwritten by this run (finding 6).** Before the copy, the target tag is read. Absent: copy. Same digest: no copy, the signature is still made. Another digest: refused, and the fix is at the registry. The tag is protected there (manual step 7), so the owner finds who moved it in the registry's history, then restores the scanned digest with the registry's own tooling (and re-runs under the same tag) or publishes the image under a new tag and imports that. The tool does not delete tags. Only the registry's `MANIFEST_UNKNOWN` or `NAME_UNKNOWN` means absent; any other failure refuses. **The read and the copy are not atomic** (third review, finding 1): see the next bullet and manual step 7.
- **Environment per tool (finding 1).** Each child gets an explicit environment with only `PATH`, the proxy variables and `HOME`/`TMPDIR` in the run directory. Scanners and source reads get no registry login. Copy, target check and verification get the login (`DOCKER_CONFIG`). Only cosign gets the key and its password. Error text is scrubbed of the secret values.
- **Reference grammar (finding 8).** Each path segment is checked on its own (the panel's `REPO_SEGMENT`). A bare `sha256:<hex>` is refused with an image-id message. A second colon is refused, not read as a tag. A registry port is a host, not a tag.
- **Target (finding 9).** The host must start with a letter or digit, so no value can read as a flag. The panel's `ZOT_HOST` rule (`apps/api/src/registries/import.ts`) still allows a leading dash; tightening it is outside this change and goes to `docs/debt.md`.
- **Trusted key (finding 10).** The tool copies `images/cosign.pub` into the run directory only after its sha256 matches `EXPECTED_PUBLIC_KEY_SHA256`. The constant lives in the tool, so it is reviewed like the rest of main; the signing job runs only from main.
- **Runtime: plain Promise.** `tools/import-image` is a standalone script with no dependency and no Effect layer. AGENTS.md's Effect rules cover `apps/api` and `apps/agent`. The one process boundary is `runArgv` (`Bun.spawn`), and the Promise is confined there.
- **Concurrency: one group for every ref.** Two imports of the same tag on different refs would race on the target check and the copy.
- **Residual risk: the registry login is written to disk.** `crane auth login` writes the base64 credential into `DOCKER_CONFIG` inside the run directory (a `0700` directory, the file `0600`). The directory is removed in a `finally`, by the SIGINT and SIGTERM handler (`src/run-dir.ts`), and by the `if: always()` step in both jobs, which covers SIGKILL. The login happens after the gate (third review, finding 5), so a refused scan writes no login. A credential helper would avoid the file; not done.

#### Review findings (second review)

- **Finding 1, the gate.** `if: github.ref == 'refs/heads/main'` on both jobs. It is a gate in the file only: a branch that edits the file removes it. The sign job's protection is the environment's deployment-branch rule (manual step 1). For the scan job there is no such rule: a branch's scan code runs, on an ephemeral mesh runner with no secret. Its reach is the mesh (Zot, other hosts), and no setting in the repository closes that. Residual, accepted for phase 1.
- **Finding 2, shared runners.** Both jobs now take `[self-hosted, scalia-mesh, ephemeral]`, so each runs on a fresh runner and the tool cache is not shared (manual step 6).
- **Finding 3, the login after a signal.** A SIGINT or SIGTERM handler removes the run directory and then exits (130 or 143). The test calls the handler with a recording exit; no real signal is sent. SIGKILL cannot be caught, so the sign job's `if: always()` step removes `$RUNNER_TEMP/import-image-run`, a fixed path (`RUN_DIR_NAME`). The fixed path is safe because one job runs per ephemeral runner. A local run on a machine with two runs at once would share the directory; not supported.
- **Finding 4, cosign in the scan job.** The scan job has the same `sigstore/cosign-installer` step as the sign job, before the first `cosign verify-blob`. Same SHA and same `cosign-release: v3.1.6`; the pin is unchanged.
- **Finding 5, output of the secrets.** The step's environment reaches the shell and the programs it starts, so the step's secrets are visible to them. Only cosign receives the key (the tool's `signEnv`). The result goes to a file by redirection and is printed with `cat`; `tee` is gone, so no pipe starts a second program. The scan step's `tee` is gone too.
- **Finding 6, the tests.** The assertion that the constant is still `null` is deleted, not edited. Added: the signing order (the key check runs before the trust copy, the login, and any registry call, tested with a recorded call order), the full order for a valid key, the scan-only run with no key (the key is never read, sign is never called), the signal cleanup, and the fixed-path leftover cleanup.
- **Finding 7, the target.** The tool already re-read the target after the copy. Its refusal text said "the copy holds ..." and pointed at the push identity, which is the wrong fix for a writer that moved the tag. Now it names the cause (the tag changed while the import ran) and the fix (check the tag's history, import under another tag). **This is a narrowing, not a lock.** The check and the copy are not atomic: a writer that sets the tag between them is overwritten by our copy, and the re-read then sees our digest and passes. Only Zot tag immutability (manual step 7) closes that window. The re-read catches a writer that moves the tag after our copy.
- **Finding 8, the severity set.** The `BLOCKING` comment now says the set matches the panel for its default threshold (`high`) only. The panel's `scanFailOn` is per policy (`critical`, `high` or `none`); with `critical` the panel would pass an unfixed HIGH, and this tool still refuses it. The tool does not read the connection's setting. Changing the tool to read it is out of scope and goes to `docs/debt.md`.

#### Review findings (third review)

- **Finding 1, the tag check is not atomic with the copy.** The comments in `pipeline.ts` and this section said the tag is never overwritten. That was false in the window between the check and the copy: a writer that sets the tag there is replaced by our copy, the re-read sees the scanned digest, and the import signs. The code now says so, and a test pins the window (`a move between the check and the copy that our copy replaces is not caught`). Closing it is manual step 7, required before the first run. A test models a move whose post-copy read differs, and it refuses (`...refused when the post-copy read differs, and not signed`).
- **Finding 2, the signal handler.** A removal that threw skipped the exit, so Bun exited 1 instead of 130 or 143. The handler now exits with the signal's code in every case, and reports a failed removal on stderr. Test: `a removal that throws still exits with the signal code`.
- **Finding 3, the scan job's cleanup.** The scan job has the same `if: always()` removal step as the sign job, on the same fixed path.
- **Finding 4, the ephemeral label.** The label is a request, not a guarantee (manual step 6). The runner context has no field that shows `--ephemeral`, so no workflow check was added; the registration is the control.
- **Finding 5, the login order.** The login is now a port that runs after the gate and the SBOM, before the target check. A refused scan never logs in. The copy, sign and verify run after the gate in the sign path (confirmed). Residual: the run directory holds the login from the login until the run ends, as before.
- **Finding 6, the refusal text.** The "import under another tag" fix was wrong: the registry must be fixed, and a retry under the same tag is refused until it is. The text now names the steps: find who set the tag, delete it or restore it to the scanned digest, re-run. The same fix replaces the wrong advice in the post-copy refusal.
- **Finding 7, the workflow comment.** The signing order is in `src/run.ts`, not `src/pipeline.ts`. The comment now says both.

### Validated

- `cd tools/import-image && bun test`: 74 pass (68 after the second review, 56 before it, 21 before the first). Tests cover every finding that does not need the network, including a real `runArgv` run that proves a child gets only the environment it is given.
- With the Darwin builds of crane 0.22.1, Trivy 0.76.2 and Syft 1.57.2 (checksums checked against the release checksum files), run through the real ports: the tag-level alpine index is refused at resolve; the platform manifest scans to 14 packages; a `.trivyignore` and a `trivy.yaml` placed in the process directory do not change the findings; `--config ""` for trivy and an existing file for syft both stop the cwd config.
- The Linux pins in the workflow match the upstream checksum files for the same releases (crane, Trivy, Syft, both architectures).
- The workflow YAML parses; `secrets.*` appears only in the sign job's step.

### Not validated

- The workflow on GitHub: the self-hosted runner, the environment, the secrets, `ZOT_TARGET`, the key.
- The `ephemeral` runner label and the `--ephemeral` registration (manual step 6), the `if:` gate on a real dispatch from another branch (the run shows as skipped, not failed), and the cleanup steps after a cancel.
- Tag immutability at Zot (manual step 7): not checked on a real Zot.
- The push to Zot and the signature with the real key; the Zot answer for a missing tag (manual step 5).
- Linux execution of the tools (only the Darwin builds ran locally).
- Private source images: the scanners get no source credentials, so a private source fails at resolve (refused, not signed).
