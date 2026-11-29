// The agent CA files (T021, ADR-022). The panel's step (apps/api/src/cli/agent-ca.ts) creates the root and the intermediate in
// memory; this writes them. The intermediate goes where the panel reads it (SCALIA_AGENT_CA_CERT, SCALIA_AGENT_CA_KEY), the key
// given to the panel's user. The root goes to the operator's offline directory (removable media): its key is never written
// anywhere else, and the operator takes it off the host after the run. Every file is created exclusively, so an existing CA is
// never overwritten, and a failure removes the files this run wrote.
import { AgentCaResult } from "@scalia/contracts";
import { Effect, FileSystem, Path } from "effect";
import { PlatError } from "@/client";
import type { KekOwner } from "@/init/kek-file";
import { panelStepCommand, runPanelStep } from "@/init/panel-step";

export const INTERMEDIATE_COMMON_NAME = "Scalia agent CA";
export const ROOT_CERT_FILE = "root-ca.pem";
export const ROOT_KEY_FILE = "root-ca.key";

const CA_STEP = {
  command: panelStepCommand("agent-ca"),
  what: "agent CA",
  unreported: "Run scalia init again: no CA file was written",
};

export type AgentCaFiles = {
  readonly rootDir: string;
  readonly certPath: string;
  readonly keyPath: string;
};

// Writes the four files, in order, each created exclusively. Returns the paths written; on a failure the ones already written
// are removed before the refusal goes up.
export const writeAgentCaFiles = Effect.fnUntraced(function* (
  pems: AgentCaResult,
  files: AgentCaFiles,
  owner: KekOwner,
): Effect.fn.Return<ReadonlyArray<string>, PlatError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const written: string[] = [];
  const write = (target: string, text: string, mode: number, chownTo?: KekOwner) =>
    Effect.gen(function* () {
      yield* fs.writeFileString(target, text, { flag: "wx", mode });
      written.push(target);
      // The umask can only remove bits; chmod sets the mode the panel and the operator expect.
      yield* fs.chmod(target, mode);
      if (chownTo !== undefined) yield* fs.chown(target, chownTo.uid, chownTo.gid);
    }).pipe(
      Effect.mapError(
        (error) =>
          new PlatError({
            message: "scalia init stopped",
            cause: `the CA file ${target} cannot be written: ${error.message}`,
            fix: "Check that its directory exists, that no CA file is already there, and that scalia init runs as root, then run it again",
          }),
      ),
    );
  yield* Effect.gen(function* () {
    yield* write(path.join(files.rootDir, ROOT_KEY_FILE), pems.rootKeyPem, 0o400);
    yield* write(path.join(files.rootDir, ROOT_CERT_FILE), pems.rootCertificatePem, 0o444);
    yield* write(files.certPath, pems.intermediateCertificatePem, 0o444);
    yield* write(files.keyPath, pems.intermediateKeyPem, 0o400, owner);
  }).pipe(
    Effect.onError(() =>
      Effect.forEach(written, (target) => fs.remove(target).pipe(Effect.ignore), { discard: true }),
    ),
  );
  return written;
});

export const createAgentCaFiles = (rootCommonName: string, files: AgentCaFiles, owner: KekOwner) =>
  runPanelStep(
    CA_STEP,
    { rootCommonName, intermediateCommonName: INTERMEDIATE_COMMON_NAME },
    AgentCaResult,
  ).pipe(Effect.flatMap((pems) => writeAgentCaFiles(pems, files, owner)));
