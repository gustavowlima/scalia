// Custom domain procedures (T082): domain.add, domain.verify and domain.remove. The rules (host validation, the single
// owner per host, the TXT proof) live in domains/custom.ts. This module authorizes the call, runs those rules with the
// DomainStore and TxtResolver services, maps their refusals to the contract's errors, and audits the outcome.
// handlers.ts spreads it in with one line, as it does web-procedures.ts.
import {
  type Conflict,
  type Domain,
  HostTaken,
  NotFound,
  NotVerified,
  type PanelRpcs,
  ValidationError,
} from "@scalia/contracts";
import { Effect } from "effect";
import type { RpcGroup } from "effect/rpc";
import { domainAdd, localAuditActions as localActions } from "@/audit/actions";
import { recordSuccess } from "@/audit/record";
import {
  addCustomDomain,
  type DnsUnavailable,
  DomainStore,
  type DomainStoreShape,
  type DomainView,
  removeCustomDomain,
  TxtResolver,
  type TxtResolverShape,
  validateCustomHost,
  verifyCustomDomain,
} from "@/domains/custom";
import { authorizeCall, panelAction, required, serviceTarget, subject } from "@/rpc/access";
import type { AuthenticatorShape } from "@/rpc/ports";
import { callerOf } from "@/rpc/ports";
import type { Store } from "@/rpc/store";

type DomainTag = "domain.add" | "domain.verify" | "domain.remove";
type DomainHandlers = Pick<RpcGroup.HandlersFrom<PanelRpcs>, DomainTag>;

const toDomain = (view: DomainView): typeof Domain.Type => ({
  id: view.id,
  serviceId: view.serviceId,
  host: view.host,
  kind: "custom",
  status: view.status,
  expectedTxt: `${view.txt.name} TXT ${view.txt.value}`,
});

const invalidHost = (field: "host", input: string) => {
  const checked = validateCustomHost(input);
  return checked.ok
    ? Effect.succeed(checked.value)
    : Effect.fail(new ValidationError({ field, cause: checked.cause, fix: checked.fix }));
};

// The row must belong to the service the caller named: a host on another service is refused as not registered there.
const ownedByService = (serviceId: string, host: string) =>
  Effect.gen(function* () {
    const domains = yield* DomainStore;
    const row = yield* domains.findByHost(host);
    if (row === null || row.serviceId !== serviceId)
      return yield* Effect.fail(
        new NotFound({
          cause: `domain "${host}" is not registered on service "${serviceId}"`,
          fix: "Check the service id and host, or add the domain to this service",
        }),
      );
    return row;
  });

// Maps a refusal of the custom-domain rules to the error the contract declares for the procedure.
const addRefusal = (error: Conflict) => new HostTaken({ cause: error.cause, fix: error.fix });
const verifyRefusal = (error: Conflict | DnsUnavailable) =>
  new NotVerified({ cause: error.cause, fix: error.fix });

// domain.add mints the audit target id before the host is checked, so a refused add is still audited against a target.
export type DomainServices = {
  readonly domains: DomainStoreShape;
  readonly dns: TxtResolverShape;
  // Starts the first issuance of a domain once it is verified (handlers.ts passes it from the server; absent: none).
  readonly issue?: ((host: string) => Effect.Effect<void>) | undefined;
};

// The rules' services are provided per call. The handler type is R = never, so the RPC layer cannot carry them.
const served =
  (services: DomainServices) =>
  <A, E>(effect: Effect.Effect<A, E, DomainStore | TxtResolver>) =>
    effect.pipe(
      Effect.provideService(DomainStore, services.domains),
      Effect.provideService(TxtResolver, services.dns),
    );

export const domainProcedures = (
  store: Store,
  authenticator: AuthenticatorShape,
  services: DomainServices,
) =>
  ({
    "domain.add": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        const target = { type: "domain", id: crypto.randomUUID() };
        yield* authorizeCall(store, principal, "domain.add", ancestry, domainAdd, target);
        // addCustomDomain validates the host itself, so a bad host is refused with its ValidationError.
        const view = yield* addCustomDomain({
          host: payload.host,
          serviceId: payload.serviceId,
        }).pipe(Effect.catchTag("Conflict", (error) => Effect.fail(addRefusal(error))));
        recordSuccess(panelAction(domainAdd), subject(principal, target, ancestry.orgId));
        return toDomain(view);
      }).pipe(served(services)),

    "domain.verify": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const host = yield* invalidHost("host", payload.host);
        const target = { type: "domain", id: host };
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        yield* authorizeCall(
          store,
          principal,
          "domain.verify",
          ancestry,
          localActions.domainVerify,
          target,
        );
        const before = yield* ownedByService(payload.serviceId, host);
        const view = yield* verifyCustomDomain(host).pipe(
          Effect.catchTags({
            Conflict: (error) => Effect.fail(verifyRefusal(error)),
            DnsUnavailable: (error) => Effect.fail(verifyRefusal(error)),
          }),
        );
        // The first verification starts the first issuance, in the background: the verification answers without waiting for
        // the ACME order. A later verification of a verified domain starts nothing.
        if (
          before.status === "pending_verification" &&
          view.status === "verified" &&
          services.issue !== undefined
        )
          yield* Effect.forkDetach(services.issue(host));
        recordSuccess(
          panelAction(localActions.domainVerify),
          subject(principal, target, ancestry.orgId),
        );
        return toDomain(view);
      }).pipe(served(services)),

    "domain.remove": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const service = yield* required(
          "service",
          payload.serviceId,
          () => store.services.get(payload.serviceId),
          "Check the service id, or create the service first",
        );
        const host = yield* invalidHost("host", payload.host);
        const target = { type: "domain", id: host };
        const ancestry = yield* Effect.promise(() => serviceTarget(store, service));
        yield* authorizeCall(
          store,
          principal,
          "domain.remove",
          ancestry,
          localActions.domainRemove,
          target,
        );
        yield* ownedByService(payload.serviceId, host);
        yield* removeCustomDomain(host);
        recordSuccess(
          panelAction(localActions.domainRemove),
          subject(principal, target, ancestry.orgId),
        );
        return undefined;
      }).pipe(served(services)),
  }) satisfies DomainHandlers;
