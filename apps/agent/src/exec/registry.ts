// Podman's client credentials for the image registry (spec registry-pull). The VM presents its identity certificate to the
// Zot proxy, which maps CN=vm-<id> to the read-only user. The identity key stays sealed on disk (ADR-019): the key, the
// certificate and the panel's CA (which also signs the Zot proxy's certificate) are written to RAM, /run/scalia/registry/<host>,
// and /etc/containers/certs.d/<host>/ links to them. A reboot clears the RAM copy; agent-net asks again at start.
import type { RegistryCredentialsQuery } from "@scalia/contracts";
import { Effect, FileSystem } from "effect";
import { identityPrivateKey } from "@/exec/keys";
import type { SealVault } from "@/exec/seal";
import { pkcs8Pem } from "@/net/identity";
import { message } from "@/reconcile/types";

export const REGISTRY_RUN_DIR = "/run/scalia/registry";
export const CERTS_DIR = "/etc/containers/certs.d";
// The panel's CA, written by packaging/agent/install.sh (SCALIA_PANEL_CA_FILE).
export const PANEL_CA_FILE = "/etc/scalia/panel-ca.pem";

type Refusal = { readonly cause: string; readonly fix: string };

export const writeRegistryCredentials = (
  query: RegistryCredentialsQuery,
): Effect.Effect<void, Refusal, FileSystem.FileSystem | SealVault> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const key = yield* identityPrivateKey;
    const failed = (what: string) => (error: unknown) => ({
      cause: `could not ${what}: ${message(error)}`,
      fix: "check that agent-exec, running as root, can write /run/scalia and /etc/containers/certs.d",
    });
    const ca = yield* fs.readFileString(PANEL_CA_FILE).pipe(
      Effect.mapError(() => ({
        cause: `${PANEL_CA_FILE} cannot be read, so the registry's certificate cannot be checked`,
        fix: "run packaging/agent/install.sh again: it writes the panel's CA there",
      })),
    );
    const run = `${REGISTRY_RUN_DIR}/${query.host}`;
    const links = `${CERTS_DIR}/${query.host}`;
    yield* fs
      .makeDirectory(run, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(failed(`create ${run}`)));
    // Mode at creation, so the key is never readable by others, not even for an instant.
    yield* fs.remove(`${run}/client.key`, { force: true }).pipe(Effect.ignore);
    yield* fs
      .writeFileString(`${run}/client.key`, pkcs8Pem(key), { mode: 0o600 })
      .pipe(Effect.mapError(failed("write the client key")));
    yield* fs
      .writeFileString(`${run}/client.cert`, query.certificatePem, { mode: 0o644 })
      .pipe(Effect.mapError(failed("write the client certificate")));
    yield* fs
      .writeFileString(`${run}/ca.crt`, ca, { mode: 0o644 })
      .pipe(Effect.mapError(failed("write the CA")));
    yield* fs
      .makeDirectory(links, { recursive: true, mode: 0o755 })
      .pipe(Effect.mapError(failed(`create ${links}`)));
    yield* Effect.forEach(
      ["client.key", "client.cert", "ca.crt"],
      (name) =>
        fs
          .remove(`${links}/${name}`, { force: true })
          .pipe(
            Effect.ignore,
            Effect.andThen(fs.symlink(`${run}/${name}`, `${links}/${name}`)),
            Effect.mapError(failed(`link ${links}/${name}`)),
          ),
      { discard: true },
    );
  });
