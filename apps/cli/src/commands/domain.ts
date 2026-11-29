import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { PanelService } from "@/client";
import { emit, runCommand } from "@/commands/output";

// Every domain belongs to one service, named by its full reference (<project>/<environment>/<service>).
const serviceFlag = Flag.String("service").pipe(
  Flag.withDescription("Service that serves the domain, as <project>/<environment>/<service>"),
);
const domainArgument = Argument.String("domain");

const domainAdd = Command.make(
  "add",
  { domain: domainArgument, service: serviceFlag },
  ({ domain, service }) =>
    runCommand("domain add", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const record = yield* client.addDomain({ domain, service });
        yield* emit(json, "domain add", { record }, [
          `Added ${domain} to ${service}.`,
          "Create this TXT record at your DNS provider, then run `scalia domain verify`:",
          `  name:  ${record.txt.name}`,
          `  value: ${record.txt.value}`,
        ]);
      }),
    ),
).pipe(Command.withDescription("Add a domain to a service and show the TXT record to create."));

const statusLine = (status: {
  readonly domain: string;
  readonly certificate: string;
  readonly expiresAt: string | null;
}) =>
  `${status.domain}: ${status.certificate}${status.expiresAt === null ? "" : `, certificate expires ${status.expiresAt}`}`;

const domainStatus = Command.make(
  "status",
  { domain: domainArgument, service: serviceFlag },
  ({ domain, service }) =>
    runCommand("domain status", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const status = yield* client.domainStatus({ domain, service });
        yield* emit(json, "domain status", { status }, [statusLine(status)]);
      }),
    ),
).pipe(Command.withDescription("Show the verification and certificate status of a domain."));

const domainVerify = Command.make(
  "verify",
  { domain: domainArgument, service: serviceFlag },
  ({ domain, service }) =>
    runCommand("domain verify", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const status = yield* client.verifyDomain({ domain, service });
        yield* emit(json, "domain verify", { status }, [statusLine(status)]);
      }),
    ),
).pipe(
  Command.withDescription(
    "Check the TXT record and verify the domain; its certificate is issued next.",
  ),
);

const domainRemove = Command.make(
  "remove",
  { domain: domainArgument, service: serviceFlag },
  ({ domain, service }) =>
    runCommand("domain remove", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        yield* client.removeDomain({ domain, service });
        yield* emit(json, "domain remove", { domain, service }, [
          `Removed ${domain} from ${service}.`,
        ]);
      }),
    ),
).pipe(Command.withDescription("Remove a domain from a service."));

export const domain = Command.make("domain").pipe(
  Command.withDescription("Manage domains."),
  Command.withSubcommands([domainAdd, domainStatus, domainVerify, domainRemove]),
);
