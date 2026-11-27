import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { PanelService } from "@/client";
import { emit, runCommand } from "@/commands/output";

const domainAdd = Command.make(
  "add",
  {
    domain: Argument.String("domain"),
    service: Flag.String("service").pipe(Flag.withDescription("Service that serves this domain")),
  },
  ({ domain, service }) =>
    runCommand("domain add", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const record = yield* client.addDomain({ domain, service });
        yield* emit(json, "domain add", { record }, [
          `Added ${domain} to ${service}.`,
          "Create this TXT record at your DNS provider to verify the domain:",
          `  name:  ${record.txt.name}`,
          `  value: ${record.txt.value}`,
        ]);
      }),
    ),
).pipe(Command.withDescription("Add a domain to a service and show the TXT record to create."));

const domainStatus = Command.make("status", { domain: Argument.String("domain") }, ({ domain }) =>
  runCommand("domain status", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const status = yield* client.domainStatus({ domain });
      yield* emit(json, "domain status", { status }, [
        `${status.domain}: certificate ${status.certificate}${status.expiresAt === null ? "" : `, expires ${status.expiresAt}`}`,
      ]);
    }),
  ),
).pipe(Command.withDescription("Show the certificate status of a domain."));

export const domain = Command.make("domain").pipe(
  Command.withDescription("Manage domains."),
  Command.withSubcommands([domainAdd, domainStatus]),
);
