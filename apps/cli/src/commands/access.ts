import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { PanelService } from "@/client";
import { confirmDestructive } from "@/commands/confirm";
import { emit, runCommand } from "@/commands/output";
import { requireIsoTime } from "@/commands/validate";

const roleFlag = Flag.String("role").pipe(
  Flag.withDescription("Role to grant, e.g. admin or viewer"),
);

const memberSet = Command.make(
  "set",
  { user: Argument.String("user"), role: roleFlag },
  ({ user, role }) =>
    runCommand("member set", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const member = yield* client.setMember({ user, role });
        yield* emit(json, "member set", { member }, [`${member.user} is now ${member.role}.`]);
      }),
    ),
).pipe(Command.withDescription("Add a member or change their role."));

const memberRemove = Command.make("remove", { user: Argument.String("user") }, ({ user }) =>
  runCommand("member remove", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      yield* client.removeMember({ user });
      yield* emit(json, "member remove", { user }, [`Removed ${user}.`]);
    }),
  ),
).pipe(Command.withDescription("Remove a member."));

export const member = Command.make("member").pipe(
  Command.withDescription("Manage members."),
  Command.withSubcommands([memberSet, memberRemove]),
);

const tokenCreate = Command.make(
  "create",
  {
    name: Argument.String("name"),
    role: Flag.String("role").pipe(
      Flag.withDefault("viewer"),
      Flag.withDescription(
        "owner, admin, deployer, viewer or secret-reader; never more than your own role",
      ),
    ),
    days: Flag.Int("days").pipe(
      Flag.withDefault(30),
      Flag.withDescription("Lifetime in days, 1 to 365"),
    ),
    project: Flag.optional(
      Flag.String("project").pipe(Flag.withDescription("Scope the token to this project")),
    ),
  },
  ({ name, role, days, project }) =>
    runCommand("token create", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const created = yield* client.createToken({
          name,
          role,
          days,
          project: Option.getOrUndefined(project),
        });
        yield* emit(
          json,
          "token create",
          { token: { id: created.id, name: created.name, value: created.token } },
          [
            `Token ${created.name} (${created.id}): ${created.token}`,
            "This token is shown once and will not be shown again. Store it now.",
          ],
        );
      }),
    ),
).pipe(Command.withDescription("Create an API token. It is printed once."));

const tokenRevoke = Command.make(
  "revoke",
  {
    id: Argument.String("id"),
    yes: Flag.Boolean("yes").pipe(
      Flag.withDescription("Skip the confirmation prompt"),
      Flag.withDefault(false),
    ),
  },
  ({ id, yes }) =>
    runCommand("token revoke", (json) =>
      Effect.gen(function* () {
        yield* confirmDestructive(`revoke token ${id}`, yes);
        const client = yield* PanelService;
        yield* client.revokeToken({ id });
        yield* emit(json, "token revoke", { id }, [`Revoked token ${id}.`]);
      }),
    ),
).pipe(Command.withDescription("Revoke an API token. Asks for confirmation first."));

export const token = Command.make("token").pipe(
  Command.withDescription("Manage API tokens."),
  Command.withSubcommands([tokenCreate, tokenRevoke]),
);

const auditQuery = Command.make(
  "query",
  {
    limit: Flag.Int("limit").pipe(
      Flag.withDescription("Maximum events to return"),
      Flag.withDefault(50),
    ),
    since: Flag.optional(Flag.String("since").pipe(Flag.withDescription("ISO 8601 start time"))),
    actor: Flag.optional(
      Flag.String("actor").pipe(Flag.withDescription("Only events from this actor")),
    ),
  },
  ({ limit, since, actor }) =>
    runCommand("audit query", (json) =>
      Effect.gen(function* () {
        const sinceTime = Option.isSome(since)
          ? yield* requireIsoTime("--since", since.value)
          : undefined;
        const client = yield* PanelService;
        const events = yield* client.queryAudit({
          limit,
          ...(sinceTime === undefined ? {} : { since: sinceTime }),
          ...(Option.isSome(actor) ? { actor: actor.value } : {}),
        });
        yield* emit(
          json,
          "audit query",
          { events },
          events.length === 0
            ? ["No audit events match."]
            : events.map((e) => `${e.at}  ${e.actor}  ${e.action}  ${e.target}`),
        );
      }),
    ),
).pipe(Command.withDescription("Query the audit log."));

const auditExport = Command.make(
  "export",
  {
    format: Flag.String("format").pipe(
      Flag.withDescription("ndjson or json"),
      Flag.withDefault("ndjson"),
    ),
    since: Flag.optional(Flag.String("since").pipe(Flag.withDescription("ISO 8601 start time"))),
  },
  ({ format, since }) =>
    runCommand("audit export", (json) =>
      Effect.gen(function* () {
        const sinceTime = Option.isSome(since)
          ? yield* requireIsoTime("--since", since.value)
          : undefined;
        const client = yield* PanelService;
        const exported = yield* client.exportAudit({
          format,
          ...(sinceTime === undefined ? {} : { since: sinceTime }),
        });
        yield* emit(json, "audit export", { export: exported }, [exported.content]);
      }),
    ),
).pipe(Command.withDescription("Export the audit log to stdout."));

export const audit = Command.make("audit").pipe(
  Command.withDescription("Read the audit log."),
  Command.withSubcommands([auditQuery, auditExport]),
);

export const org = Command.make("org", {}, () =>
  runCommand("org", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const found = yield* client.getOrg();
      yield* emit(json, "org", { org: found }, [`${found.name} (${found.slug}, ${found.id})`]);
    }),
  ),
).pipe(Command.withDescription("Show the organization this CLI works in."));
