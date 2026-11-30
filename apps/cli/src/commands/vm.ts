import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { PanelService, type Vm } from "@/client";
import { confirmDestructive } from "@/commands/confirm";
import { emit, runCommand } from "@/commands/output";

const vmLine = (vm: Vm) =>
  `${vm.name}  ${vm.id}  ${vm.status}${vm.cordoned ? "  cordoned" : ""}${vm.maintenance ? "  maintenance" : ""}${vm.os === undefined ? "" : `  ${vm.os}`}`;

const vmToken = Command.make(
  "token",
  {
    roles: Flag.String("roles").pipe(
      Flag.withDefault("worker"),
      Flag.withDescription("Comma-separated roles the VM registers with: worker, edge"),
    ),
    vm: Flag.String("vm").pipe(
      Flag.optional,
      Flag.withDescription(
        "An existing VM to enroll again, when its certificate expired; its own roles are used",
      ),
    ),
  },
  ({ roles, vm }) =>
    runCommand("vm token", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const issued = yield* client.issueVmToken({
          ...(Option.isSome(vm) ? { vm: vm.value } : {}),
          roles: roles
            .split(",")
            .map((role) => role.trim())
            .filter((role) => role !== ""),
        });
        yield* emit(json, "vm token", { token: issued.token, expiresAt: issued.expiresAt }, [
          `Enrollment token: ${issued.token}`,
          Option.isSome(vm)
            ? `Expires at ${issued.expiresAt}. Set it as SCALIA_REGISTRATION_TOKEN on ${vm.value} and restart its agent.`
            : `Expires at ${issued.expiresAt}. Use it once to connect a VM.`,
        ]);
      }),
    ),
).pipe(
  Command.withDescription(
    "Issue an enrollment token for a new VM, or to enroll an existing VM again.",
  ),
);

const vmList = Command.make("list", {}, () =>
  runCommand("vm list", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const vms = yield* client.listVms();
      yield* emit(json, "vm list", { vms }, vms.length === 0 ? ["No VMs."] : vms.map(vmLine));
    }),
  ),
).pipe(Command.withDescription("List VMs."));

const vmGet = Command.make("get", { vm: Argument.String("vm") }, ({ vm }) =>
  runCommand("vm get", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const found = yield* client.getVm({ vm });
      yield* emit(json, "vm get", { vm: found }, [vmLine(found)]);
    }),
  ),
).pipe(Command.withDescription("Show a VM."));

const vmCordon = Command.make("cordon", { vm: Argument.String("vm") }, ({ vm }) =>
  runCommand("vm cordon", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const updated = yield* client.cordonVm({ vm });
      yield* emit(json, "vm cordon", { vm: updated }, [
        `Cordoned ${vm}: no new work will be placed.`,
      ]);
    }),
  ),
).pipe(Command.withDescription("Stop placing new work on a VM."));

const vmUncordon = Command.make("uncordon", { vm: Argument.String("vm") }, ({ vm }) =>
  runCommand("vm uncordon", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const updated = yield* client.uncordonVm({ vm });
      yield* emit(json, "vm uncordon", { vm: updated }, [
        `Uncordoned ${vm}: new work can be placed again.`,
      ]);
    }),
  ),
).pipe(Command.withDescription("Place new work on a cordoned VM again."));

const vmDrain = Command.make("drain", { vm: Argument.String("vm") }, ({ vm }) =>
  runCommand("vm drain", (json) =>
    Effect.gen(function* () {
      const client = yield* PanelService;
      const updated = yield* client.drainVm({ vm });
      yield* emit(json, "vm drain", { vm: updated }, [`Draining ${vm}.`]);
    }),
  ),
).pipe(Command.withDescription("Move the work off a VM."));

const vmMaintenance = Command.make(
  "maintenance",
  {
    vm: Argument.String("vm"),
    enable: Flag.Boolean("enable").pipe(
      Flag.withDescription("Enter maintenance; use --no-enable to leave it"),
    ),
  },
  ({ vm, enable }) =>
    runCommand("vm maintenance", (json) =>
      Effect.gen(function* () {
        const client = yield* PanelService;
        const updated = yield* client.setVmMaintenance({ vm, enabled: enable });
        yield* emit(json, "vm maintenance", { vm: updated }, [
          `${vm} maintenance: ${enable ? "on" : "off"}.`,
        ]);
      }),
    ),
).pipe(Command.withDescription("Turn maintenance mode on or off for a VM."));

const vmDecommission = Command.make(
  "decommission",
  {
    vm: Argument.String("vm"),
    yes: Flag.Boolean("yes").pipe(
      Flag.withDescription("Skip the confirmation prompt"),
      Flag.withDefault(false),
    ),
  },
  ({ vm, yes }) =>
    runCommand("vm decommission", (json) =>
      Effect.gen(function* () {
        yield* confirmDestructive(`decommission VM ${vm}`, yes);
        const client = yield* PanelService;
        yield* client.decommissionVm({ vm });
        yield* emit(json, "vm decommission", { vm }, [`Decommissioned ${vm}.`]);
      }),
    ),
).pipe(Command.withDescription("Remove a VM from the panel. Asks for confirmation first."));

export const vm = Command.make("vm").pipe(
  Command.withDescription("Manage VMs."),
  Command.withSubcommands([
    vmToken,
    vmList,
    vmGet,
    vmUncordon,
    vmCordon,
    vmDrain,
    vmMaintenance,
    vmDecommission,
  ]),
);
