// `scalia init` (T021): the first-run ceremony on the panel host. It prints the plan, then runs it (init/run.ts): the KEK
// is split into shares, the first administrator is created, the KEK file the panel reads at start is written, and one
// share is printed per holder. The offline root CA steps are printed for the operator and not run here.
import { BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem } from "effect";
import { Command, Flag } from "effect/cli";
import { PlatError } from "@/client";
import { emit, runCommand } from "@/commands/output";
import { createAgentCaFiles } from "@/init/agent-ca";
import { createFirstAdminProcess } from "@/init/first-admin";
import { kekOwnerOf, writeKekFile } from "@/init/kek-file";
import { type InitPlan, planInit } from "@/init/plan";
import { runInit } from "@/init/run";
import { splitKek } from "@/init/shamir";

const describeStep = (step: InitPlan["steps"][number], index: number): string => {
  const number = `${index + 1}.`;
  switch (step.kind) {
    case "create-agent-ca":
      return `${number} Create the root CA "${step.rootCommonName}" (key to ${step.rootDir}, take it offline) and the agent CA (${step.certPath}, ${step.keyPath})`;
    case "generate-kek":
      return `${number} Generate the key-encryption key (KEK) in memory`;
    case "split-kek":
      return `${number} Split the KEK into ${step.shares} shares, any ${step.threshold} rebuild it`;
    case "create-first-admin":
      return `${number} Create the first administrator for ${step.organization} (${step.email})`;
    case "write-kek-file":
      return `${number} Write the KEK file the panel reads at start (${step.path}, mode 0400)`;
    case "print-share":
      return `${number} Print one share for ${step.holder}`;
  }
};

const split = (value: string): string[] =>
  value
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");

const init = Command.make(
  "init",
  {
    org: Flag.String("org").pipe(
      Flag.withDescription("Name of the organization that runs the panel"),
    ),
    adminEmail: Flag.String("admin-email").pipe(
      Flag.withDescription("Email of the first administrator"),
    ),
    adminName: Flag.String("admin-name").pipe(
      Flag.withDescription("Display name of the first administrator"),
    ),
    adminPasswordFile: Flag.String("admin-password-file").pipe(
      Flag.withDescription(
        "File holding the first administrator's password (12 characters or more). Read once, never printed",
      ),
    ),
    kekFile: Flag.String("kek-file").pipe(
      Flag.withDescription(
        "Path of the KEK file to create. The panel reads it at start (SCALIA_KEK_FILE)",
      ),
    ),
    kekOwner: Flag.String("kek-owner").pipe(
      Flag.withDescription(
        "User that owns the KEK file: the user the panel runs as. Run scalia init as root so the file can be given to it",
      ),
      Flag.withDefault("scalia-panel"),
    ),
    rootCaName: Flag.String("root-ca-name").pipe(
      Flag.withDescription("Common name of the root CA certificate"),
    ),
    rootCaDir: Flag.String("root-ca-dir").pipe(
      Flag.withDescription(
        "Directory for the root CA key and certificate, on removable media. Take it off the host after the run",
      ),
    ),
    agentCaCert: Flag.String("agent-ca-cert").pipe(
      Flag.withDescription(
        "Path of the agent CA certificate the panel reads (SCALIA_AGENT_CA_CERT)",
      ),
      Flag.withDefault("/etc/scalia/agent-ca.pem"),
    ),
    agentCaKey: Flag.String("agent-ca-key").pipe(
      Flag.withDescription("Path of the agent CA key the panel reads (SCALIA_AGENT_CA_KEY)"),
      Flag.withDefault("/etc/scalia/agent-ca.key"),
    ),
    holders: Flag.String("holders").pipe(
      Flag.withDescription("Comma-separated names of the share holders, one share each"),
    ),
    threshold: Flag.Int("threshold").pipe(
      Flag.withDescription("How many shares rebuild the KEK"),
      Flag.withDefault(2),
    ),
  },
  ({
    org,
    adminEmail,
    adminName,
    adminPasswordFile,
    kekFile,
    kekOwner,
    rootCaName,
    rootCaDir,
    agentCaCert,
    agentCaKey,
    holders,
    threshold,
  }) =>
    runCommand("init", (json) =>
      Effect.gen(function* () {
        const plan = yield* Effect.try({
          try: () =>
            planInit({
              organization: org,
              adminEmail,
              rootCaCommonName: rootCaName,
              shareHolders: split(holders),
              threshold,
              kekFile,
              rootCaDir,
              agentCaCert,
              agentCaKey,
            }),
          catch: (error) =>
            new PlatError({
              message: "scalia init refused the plan",
              cause: error instanceof Error ? error.message : String(error),
              fix: "Fix the flag named in the cause, then run scalia init again",
            }),
        });
        if (!json) yield* Console.log(plan.steps.map(describeStep).join("\n"));

        const fs = yield* FileSystem.FileSystem;
        // The owner is looked up before anything is written: an unknown user stops the run at its start.
        const owner = yield* kekOwnerOf(kekOwner).pipe(Effect.provide(BunServices.layer));
        const password = yield* fs.readFileString(adminPasswordFile).pipe(
          Effect.map((text) => text.replace(/\r?\n$/, "")),
          Effect.mapError(
            (error) =>
              new PlatError({
                message: "scalia init stopped",
                cause: `the admin password file cannot be read: ${error.message}`,
                fix: "Write the first administrator's password to a file only you can read, and pass its path with --admin-password-file",
              }),
          ),
        );

        // Each port is Promise-based (init/run.ts), so each one runs its Effect here, with the platform services it needs.
        const outcome = yield* Effect.promise(() =>
          runInit(plan, {
            splitKek,
            createAgentCa: (step) =>
              Effect.runPromise(
                createAgentCaFiles(step.rootCommonName, step, owner).pipe(
                  Effect.provide(BunServices.layer),
                ),
              ),
            createFirstAdmin: (step) =>
              Effect.runPromise(
                createFirstAdminProcess({
                  organization: step.organization,
                  name: adminName,
                  email: step.email,
                  password,
                }).pipe(Effect.provide(BunServices.layer)),
              ).then(() => undefined),
            writeKekFile: (kek, path) =>
              Effect.runPromise(
                writeKekFile(path, kek, owner).pipe(Effect.provide(BunServices.layer)),
              ),
            removeFile: (path) => Effect.runPromise(fs.remove(path).pipe(Effect.ignore)),
            printShare: (holder, share) =>
              Effect.runSync(Console.log(`share for ${holder}: ${share.toBase64()}`)),
          }),
        );
        if (!outcome.ok)
          return yield* Effect.fail(
            new PlatError({
              message: "scalia init stopped",
              cause: outcome.cause,
              fix: outcome.fix,
            }),
          );
        yield* emit(
          json,
          "init",
          { sharesPrinted: outcome.sharesPrinted, caFiles: outcome.caFiles },
          [
            `Printed ${outcome.sharesPrinted} share(s). Give each one to its holder and store it apart.`,
            `Wrote ${outcome.caFiles.join(", ")}. Take the root CA directory (${rootCaDir}) off this host now.`,
          ],
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Run the first-time setup: the agent CA, KEK shares, the first admin and the KEK file.",
  ),
);

export const initCommand = init;
