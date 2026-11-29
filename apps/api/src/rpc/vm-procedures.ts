// VM lifecycle procedures (T074): vm.cordon, vm.drain, vm.maintenance and vm.decommission. The rules (which state may
// move where, the replica count, the drain plan, the certificate revoked before the wipe) live in vms/actions.ts. This
// module authorizes the call, runs the action with the VmFleet service, records a refusal as a denial, and reads the VM
// back for the answer. handlers.ts spreads it in with one line, as it does web-procedures.ts.
import {
  Conflict,
  type DrainWouldBreakAvailability,
  type NotFound,
  type Operation,
  type PanelRpcs,
} from "@scalia/contracts";
import { Effect } from "effect";
import type { RpcGroup } from "effect/rpc";
import { localAuditActions as localActions, vmDecommission, vmDrain } from "@/audit/actions";
import type { AuditTargetRef } from "@/audit/record";
import { recordSuccess } from "@/audit/record";
import { type AnyAction, authorizeCall, deny, panelAction, required, subject } from "@/rpc/access";
import type { AuthenticatorShape, Principal } from "@/rpc/ports";
import { callerOf } from "@/rpc/ports";
import type { Store } from "@/rpc/store";
import {
  cordon,
  decommission,
  drain,
  maintenance,
  VmFleet,
  type VmFleetShape,
  type VmHostFailed,
} from "@/vms/actions";

type VmTag = "vm.cordon" | "vm.drain" | "vm.maintenance" | "vm.decommission";
type VmHandlers = Pick<RpcGroup.HandlersFrom<PanelRpcs>, VmTag>;
type ActionError = NotFound | Conflict | DrainWouldBreakAvailability | VmHostFailed;

const VM_FIX = "Check the VM id with vm.list";

// A refusal of the action is recorded as a denial, then returned. A failed host step is returned as a Conflict: the VM
// keeps the state it had, and the cause and fix name what the agent refused.
type Refused<E> = Exclude<E, VmHostFailed> | Conflict;
const refusing =
  (principal: Principal, action: AnyAction, orgId: string, target: AuditTargetRef) =>
  <A, E extends ActionError>(
    effect: Effect.Effect<A, E, VmFleet>,
  ): Effect.Effect<A, Refused<E>, VmFleet> =>
    effect.pipe(
      Effect.mapError((error): Refused<E> => {
        if (error._tag !== "VmHostFailed")
          // Invariant: every ActionError other than VmHostFailed is in Exclude<E, VmHostFailed>, since E only ever
          // holds the errors the action declares.
          return error as Exclude<E, VmHostFailed>;
        return new Conflict({ cause: error.cause, fix: error.fix });
      }),
      Effect.catch((error) => deny(principal, action, orgId, target, error)),
    );

// vm.maintenance declares no DrainWouldBreakAvailability: a VM that still runs replicas is a Conflict for that procedure.
const asConflict = <
  A,
  E extends { readonly _tag: string; readonly cause: string; readonly fix: string },
>(
  effect: Effect.Effect<A, E, VmFleet>,
): Effect.Effect<A, Exclude<E, DrainWouldBreakAvailability> | Conflict, VmFleet> =>
  effect.pipe(
    Effect.mapError((error): Exclude<E, DrainWouldBreakAvailability> | Conflict => {
      if (error._tag !== "DrainWouldBreakAvailability")
        // Invariant: any other error of E is not DrainWouldBreakAvailability, so it keeps its own type.
        return error as Exclude<E, DrainWouldBreakAvailability>;
      return new Conflict({ cause: error.cause, fix: error.fix });
    }),
  );

export const vmProcedures = (
  store: Store,
  authenticator: AuthenticatorShape,
  fleet: VmFleetShape,
) => {
  const served = <A, E>(effect: Effect.Effect<A, E, VmFleet>) =>
    effect.pipe(Effect.provideService(VmFleet, fleet));
  return {
    "vm.cordon": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required("vm", payload.vmId, () => store.vms.get(payload.vmId), VM_FIX);
        const target = { type: "vm", id: vm.id };
        yield* authorizeCall(
          store,
          principal,
          "vm.cordon",
          { orgId: vm.orgId },
          localActions.vmCordon,
          target,
        );
        yield* cordon(vm.id).pipe(refusing(principal, localActions.vmCordon, vm.orgId, target));
        recordSuccess(panelAction(localActions.vmCordon), subject(principal, target, vm.orgId));
        return yield* required("vm", vm.id, () => store.vms.get(vm.id), VM_FIX);
      }).pipe(served),

    // ponytail: minAvailable has no rule in the spec yet, so 0 disables the count check; only the no-target refusal applies.
    "vm.drain": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required("vm", payload.vmId, () => store.vms.get(payload.vmId), VM_FIX);
        const target = { type: "vm", id: vm.id };
        yield* authorizeCall(store, principal, "vm.drain", { orgId: vm.orgId }, vmDrain, target);
        yield* drain(vm.id, 0).pipe(refusing(principal, vmDrain, vm.orgId, target));
        recordSuccess(panelAction(vmDrain), subject(principal, target, vm.orgId));
        const operation: typeof Operation.Type = {
          id: crypto.randomUUID(),
          kind: "drain",
          targetId: vm.id,
          phase: "done",
        };
        return operation;
      }).pipe(served),

    "vm.maintenance": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required("vm", payload.vmId, () => store.vms.get(payload.vmId), VM_FIX);
        const target = { type: "vm", id: vm.id };
        yield* authorizeCall(
          store,
          principal,
          "vm.maintenance",
          { orgId: vm.orgId },
          localActions.vmMaintenance,
          target,
        );
        yield* maintenance(vm.id).pipe(
          refusing(principal, localActions.vmMaintenance, vm.orgId, target),
          asConflict,
        );
        recordSuccess(
          panelAction(localActions.vmMaintenance),
          subject(principal, target, vm.orgId),
        );
        return yield* required("vm", vm.id, () => store.vms.get(vm.id), VM_FIX);
      }).pipe(served),

    "vm.decommission": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const vm = yield* required("vm", payload.vmId, () => store.vms.get(payload.vmId), VM_FIX);
        const target = { type: "vm", id: vm.id };
        yield* authorizeCall(
          store,
          principal,
          "vm.decommission",
          { orgId: vm.orgId },
          vmDecommission,
          target,
        );
        yield* decommission(vm.id).pipe(refusing(principal, vmDecommission, vm.orgId, target));
        recordSuccess(panelAction(vmDecommission), subject(principal, target, vm.orgId));
        const operation: typeof Operation.Type = {
          id: crypto.randomUUID(),
          kind: "decommission",
          targetId: vm.id,
          phase: "done",
        };
        return operation;
      }).pipe(served),
  } satisfies VmHandlers;
};
