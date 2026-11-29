// service.update (FR-022): the three platform values (spec 003, Decision 3) and the service settings: port, replicas, exposure
// and health check. The settings are recorded and take effect at the next deploy: the running release keeps its replicas, and
// the next deploy places, probes and routes by the recorded values (the engine reads them when it starts).
// The procedure lives here, not in handlers.ts, which is already over the file-size limit (AGENTS.md): the handler only
// calls updateServiceValues.
import { NotFound, type ServiceUpdateRequest } from "@scalia/contracts";
import { Effect } from "effect";
import { serviceUpdate } from "@/audit/actions";
import { recordSuccess } from "@/audit/record";
import { authorizeCall, required, serviceTarget, subject } from "@/rpc/access";
import {
  auditPlatformChanges,
  checkCommandLength,
  platformChanges,
} from "@/rpc/platform-values-procedures";
import type { Principal } from "@/rpc/ports";
import type { ServiceRecord, Store } from "@/rpc/store";

// The settings the request changes, for the audit: each names the field and its old and new value (none is secret).
const settingChanges = (
  current: ServiceRecord,
  payload: ServiceUpdateRequest,
): ReadonlyArray<string> =>
  (["port", "replicas", "exposed", "healthCheck"] as const).flatMap((field) => {
    const next = payload[field];
    if (next === undefined || JSON.stringify(next) === JSON.stringify(current[field])) return [];
    return [
      `field=${field} from=${JSON.stringify(current[field] ?? null)} to=${JSON.stringify(next)}`,
    ];
  });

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
      ...(payload.port === undefined ? {} : { port: payload.port }),
      ...(payload.replicas === undefined ? {} : { replicas: payload.replicas }),
      ...(payload.exposed === undefined ? {} : { exposed: payload.exposed }),
      ...(payload.healthCheck === undefined ? {} : { healthCheck: payload.healthCheck }),
    };
    yield* Effect.promise(() => store.services.put(updated));
    return { updated, changes };
  });

// The whole service.update: the service must exist, the caller must be allowed to manage it, the values are written and audited, and the updated service is returned as the contract's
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
    const settings = settingChanges(current, payload);
    const { updated, changes } = yield* applyPlatformUpdate(store, current, payload);
    const who = subject(principal, target, ancestry.orgId);
    auditPlatformChanges(who, changes);
    for (const detail of settings) recordSuccess(serviceUpdate, who, detail);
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
