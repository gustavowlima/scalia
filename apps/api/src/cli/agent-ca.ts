// The agent CA (T021, ADR-022). `scalia init` creates the root CA and the intermediate that signs agent certificates
// through this step. Generation only: the PEMs leave on stdout (a pipe to the CLI), which writes the intermediate for the
// panel (SCALIA_AGENT_CA_CERT, SCALIA_AGENT_CA_KEY) and the root to the operator's offline path. Nothing is written here.
//
// Entry: `bun src/cli/agent-ca.ts`, run by `scalia init` (apps/cli/src/init/agent-ca.ts). Request on stdin (AgentCaRequest),
// result on stdout (AgentCaResult), refusal on stderr ({cause, fix}) with exit code 1.
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { AgentCaRequest, type AgentCaResult } from "@scalia/contracts";
import { Console, Effect, Schema, Stdio, Stream } from "effect";
import { createIntermediateCa, createRootCa, privateKeyPem } from "@/pki/ca";

export const makeAgentCa = (request: AgentCaRequest): Effect.Effect<AgentCaResult, Error> =>
  Effect.tryPromise({
    try: async () => {
      const root = await createRootCa(request.rootCommonName, 10, true);
      const intermediate = await createIntermediateCa(
        root,
        request.intermediateCommonName,
        5,
        true,
      );
      return {
        rootCertificatePem: root.cert.toString("pem"),
        rootKeyPem: await privateKeyPem(root.keys.privateKey),
        intermediateCertificatePem: intermediate.cert.toString("pem"),
        intermediateKeyPem: await privateKeyPem(intermediate.keys.privateKey),
      };
    },
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  });

const runAgentCa = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  const input = yield* Stream.mkString(Stream.decodeText(stdio.stdin));
  const request = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(AgentCaRequest))(input);
  yield* Console.log(JSON.stringify(yield* makeAgentCa(request)));
});

if (import.meta.main) {
  BunRuntime.runMain(
    runAgentCa.pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          process.stderr.write(
            `${JSON.stringify({
              cause: `the agent CA cannot be created: ${String(error)}`,
              fix: "Check the root CA name (1 to 64 characters), then run scalia init again",
            })}\n`,
          );
          process.exitCode = 1;
        }),
      ),
      Effect.provide(BunServices.layer),
    ),
  );
}
