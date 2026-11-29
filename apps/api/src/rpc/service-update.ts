// service.update for the three platform values (spec 003, Decision 3). The other update fields (port, replicas, exposed,
// healthCheck) are not implemented yet and keep their NotImplemented answer; this procedure checks for them first.
// The procedure lives here, not in handlers.ts, which is already over the file-size limit (AGENTS.md): the handler only
// calls updateServiceValues.
import { NotFound, type ServiceUpdateRequest } from "@scalia/contracts";
import { Effect } from "effect";
import { serviceUpdate } from "@/audit/actions";
import { authorizeCall, required, serviceTarget, subject } from "@/rpc/access";
import { NotImplemented } from "@/rpc/errors";
import {
  auditPlatformChanges,
  checkCommandLength,
  platformChanges,
} from "@/rpc/platform-values-procedures";
import type { Principal } from "@/rpc/ports";
import type { ServiceRecord, Store } from "@/rpc/store";

const OTHER_UPDATE_FIELDS = ["port", "replicas", "exposed", "healthCheck"] as const;

// The fields the request sets that this feature does not implement (empty when only platform values are sent).
export const unimplementedUpdateFields = (payload: ServiceUpdateRequest): ReadonlyArray<string> =>
  OTHER_UPDATE_FIELDS.filter((field) => payload[field] !== undefined);

// Writes the platform values the request carries; a value it does not carry is kept as recorded. A refused command is
// never written.
const applyPlatformUpdate = (store: Store, current: ServiceRecord, payload: ServiceUpdateRequest) =>
  Effect.gen(function* () {
    if (payload.command !== undefined) {
      const refused = checkCommandLength(payload.command);
      if (refused !== undefined) return yield* Effect.fail(refused);
    }
    const changes = platformChanges(current, payload);
    const updated: ServiceRecord = {
      ...current,
      ...(payload.command === undefined ? {} : { command: payload.command }),
      ...(payload.runUser === undefined ? {} : { runUser: payload.runUser }),
      ...(payload.pidsLimit === undefined ? {} : { pidsLimit: payload.pidsLimit }),
    };
    yield* Effect.promise(() => store.services.put(updated));
    return { updated, changes };
  });

// The whole service.update: the service must exist, the caller must be allowed to manage it, the other fields are refused as
// not implemented, the platform values are written and audited, and the updated service is returned as the contract's
// Service (toView: the handler's view of a record; empty when the record is not complete enough to read back).
export const updateServiceValues = <A>(
  store: Store,
  principal: Principal,
  payload: ServiceUpdateRequest,
  toView: (service: ServiceRecord) => ReadonlyArray<A>,
) =>
  Effect.gen(function* () {
    const current = yield* required(
      "service",
      payload.serviceId,
      () => store.services.get(payload.serviceId),
      "Check the service id, or create the service first",
    );
    const target = { type: "service", id: current.id };
    const ancestry = yield* Effect.promise(() => serviceTarget(store, current));
    yield* authorizeCall(store, principal, "service.update", ancestry, serviceUpdate, target);
    const unimplemented = unimplementedUpdateFields(payload);
    if (unimplemented.length > 0)
      return yield* Effect.die(
        new NotImplemented({
          cause: `service.update: ${unimplemented.join(", ")} not implemented yet`,
          fix: "Send only command, runUser and pidsLimit",
        }),
      );
    const { updated, changes } = yield* applyPlatformUpdate(store, current, payload);
    auditPlatformChanges(subject(principal, target, ancestry.orgId), changes);
    const [view] = toView(updated);
    if (view === undefined)
      return yield* Effect.fail(
        new NotFound({
          cause: `service "${current.id}" has no environment, so it cannot be read back`,
          fix: "Create the service with service.create",
        }),
      );
    return view;
  });
