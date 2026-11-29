// API token procedures (spec 002-web FR-030, FR-043; 001 FR-004). create returns the plain token once and never stores
// it, list never returns it, and revoke ends the token at once: its next request is refused by the authenticator.
// handlers.ts registers them with one spread.
import {
  DuplicateRequest,
  ExpiryRequired,
  Forbidden,
  NotFound,
  type PanelRpcs,
  ValidationError,
} from "@scalia/contracts";
import { Effect } from "effect";
import type { RpcGroup } from "effect/rpc";
import { apiTokenCreate, apiTokenRevoke } from "@/audit/actions";
import { recordDenial, recordSuccess } from "@/audit/record";
import { mintApiToken } from "@/auth/api-token";
import { coversRole } from "@/authz/policy";
import { authorizeProcedure, type Target } from "@/authz/procedures";
import { checkApiTokenExpiry, hashApiToken } from "@/members/rules";
import {
  authorizeCall,
  authzPrincipal,
  deny,
  panelAction,
  readAccess,
  scopeTarget,
  subject,
} from "@/rpc/access";
import { type AuthenticatorShape, callerOf, type Principal } from "@/rpc/ports";
import type { Scope, Store } from "@/rpc/store";

type ApiTokenTag = "apiToken.create" | "apiToken.list" | "apiToken.revoke";
type ApiTokenHandlers = Pick<RpcGroup.HandlersFrom<PanelRpcs>, ApiTokenTag>;

const newId = (): string => Bun.randomUUIDv7();

// The one answer for a token id that does not exist or that the caller may not see: the same NotFound either way.
const tokenNotFound = (tokenId: string) =>
  new NotFound({
    cause: `apiToken "${tokenId}" does not exist`,
    fix: "Check the token id in the API tokens list",
  });

// The one rule for revoking a token: apiToken.revoke on the token's ancestry, with the caller's roles and, for a token
// caller, the token's scope (authorizeProcedure). Null when the caller may revoke. An empty organization is refused here
// too (the organization scope requires orgId). The list shows a token when this is null; revoke answers NotFound when not.
const revokeRefusal = async (
  store: Store,
  principal: Principal,
  target: Target,
): Promise<Forbidden | null> =>
  authorizeProcedure("apiToken.revoke", await authzPrincipal(store, principal, target), target);

export const apiTokenProcedures = (store: Store, authenticator: AuthenticatorShape) =>
  ({
    "apiToken.create": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        // Tokens carry an organization or project role only (the api_token table has no service scope).
        if (payload.scopeType === "service") {
          return yield* Effect.fail(
            new ValidationError({
              field: "scopeType",
              cause:
                "API tokens are scoped to the organization or to one project, not to a service",
              fix: "Create the token on the organization or on the project that holds the service",
            }),
          );
        }
        const scope: Scope = { scopeType: payload.scopeType, scopeId: payload.scopeId };
        const id = newId();
        const target = { type: "apiToken", id };
        const ancestry = yield* Effect.promise(() => scopeTarget(store, scope));
        const grants = yield* authorizeCall(
          store,
          principal,
          "apiToken.create",
          ancestry,
          apiTokenCreate,
          target,
        );
        // A token may not carry a role the caller's own roles on this scope do not cover (FR-043, the same rule the
        // authenticator applies when the token is used). A manage holder must also cover the role it grants.
        if (!grants.some((grant) => coversRole(grant.role, payload.role)))
          return yield* deny(
            principal,
            apiTokenCreate,
            ancestry.orgId,
            target,
            new Forbidden({
              cause: `role "${payload.role}" is above your role on this scope, so you cannot create a token with it`,
              fix: "Ask for a token with a role your own role covers, or ask an owner to create it",
            }),
          );
        const expiresAt = new Date(payload.expiresAt);
        if (Number.isNaN(expiresAt.getTime())) {
          return yield* Effect.fail(
            new ValidationError({
              field: "expiresAt",
              cause: `"${payload.expiresAt}" is not a date-time`,
              fix: "Send an ISO 8601 date-time, for example 2027-01-31T00:00:00Z",
            }),
          );
        }
        // The token lives until the requested instant, exactly; only the lifetime bounds are checked (members/rules.ts).
        const now = new Date();
        const expiry = checkApiTokenExpiry(now, expiresAt);
        if (!expiry.ok) {
          return yield* deny(
            principal,
            apiTokenCreate,
            ancestry.orgId,
            target,
            new ExpiryRequired({ cause: expiry.cause, fix: expiry.fix }),
          );
        }
        // A repeat of a create request (same idempotencyKey) is refused, naming the token the first one made: only the hash
        // is kept, so its secret cannot be returned again (bug api-token-idempotency).
        const key = payload.idempotencyKey;
        const earlier =
          key === undefined
            ? undefined
            : yield* Effect.promise(() => store.apiTokens.byIdempotencyKey(key));
        if (earlier !== undefined)
          return yield* Effect.fail(
            new DuplicateRequest({
              cause: `this request already created API token ${earlier.id}; its secret was shown once and is not kept`,
              fix: `Use that token, or revoke ${earlier.id} and send a new request (a new idempotencyKey) for another one`,
            }),
          );
        // The plain token is returned once and never stored: only its hash is (members/rules.ts).
        const token = mintApiToken();
        const expiresAtIso = expiresAt.toISOString();
        yield* Effect.promise(() =>
          store.apiTokens.insert({
            id,
            name: payload.name,
            scope,
            role: payload.role,
            tokenHash: hashApiToken(token),
            expiresAt: expiresAtIso,
            ownerUserId: principal.userId,
            ...(key === undefined ? {} : { idempotencyKey: key }),
          }),
        );
        recordSuccess(apiTokenCreate, subject(principal, target, ancestry.orgId));
        return { id, token, expiresAt: expiresAtIso };
      }),

    // Lists the tokens the caller may revoke, across the organizations it can reach. An owner or admin sees the tokens of
    // the organization and of its projects; a project admin sees its project's tokens. A token caller acts from its own
    // scope: a project token has its projectId in its target, so it sees its own project's tokens (and nothing of the
    // organization level), and an organization token sees the organization's.
    "apiToken.list": (_payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const callerToken = principal.token;
        if (callerToken !== undefined) {
          const own = yield* Effect.promise(() => scopeTarget(store, callerToken.scope));
          yield* readAccess(store, principal, "apiToken.list", own);
        }
        const tokens = yield* Effect.promise(() => store.apiTokens.list());
        const manageable = yield* Effect.promise(() =>
          Promise.all(
            tokens.map(
              async (token) =>
                (await revokeRefusal(store, principal, await scopeTarget(store, token.scope))) ===
                null,
            ),
          ),
        );
        const visible = tokens.filter((_, index) => manageable[index]);
        return yield* Effect.promise(() =>
          Promise.all(
            visible.map(async (token) => {
              const owner =
                token.ownerUserId === undefined
                  ? undefined
                  : await store.people.byId(token.ownerUserId);
              return {
                id: token.id,
                name: token.name,
                scopeType: token.scope.scopeType,
                scopeId: token.scope.scopeId,
                role: token.role,
                expiresAt: token.expiresAt,
                revoked: token.revokedAt !== undefined,
                // Optional in the contract: omitted when the store does not know the owner.
                ...(token.ownerUserId === undefined ? {} : { ownerId: token.ownerUserId }),
                ...(owner === undefined ? {} : { ownerName: owner.name }),
              };
            }),
          ),
        );
      }),

    "apiToken.revoke": (payload, { headers }) =>
      Effect.gen(function* () {
        const principal = yield* callerOf(authenticator, headers);
        const token = yield* Effect.promise(() => store.apiTokens.get(payload.tokenId));
        if (token === undefined) return yield* Effect.fail(tokenNotFound(payload.tokenId));
        const target = { type: "apiToken", id: token.id };
        const ancestry = yield* Effect.promise(() => scopeTarget(store, token.scope));
        // A caller that may not revoke the token gets the NotFound an unknown id gets, so neither an id of another
        // organization nor an id the caller can see but not revoke can be told from a missing one. The rule is the one the
        // list applies (revokeRefusal). The refusal is audited with its real cause, which the caller does not see. The
        // refused path does a few more reads and an audit write before answering; the unknown id answers at once. That gap
        // is accepted: ids are UUIDv7 generated here, so a caller cannot guess a foreign id to time (FINDING 3, decided in
        // the report).
        const refusal = yield* Effect.promise(() => revokeRefusal(store, principal, ancestry));
        if (refusal !== null) {
          recordDenial(
            panelAction(apiTokenRevoke),
            subject(principal, target, ancestry.orgId),
            refusal.cause,
          );
          return yield* Effect.fail(tokenNotFound(payload.tokenId));
        }
        // One write. A token already revoked keeps its first revocation time.
        const revokedAt = token.revokedAt ?? new Date().toISOString();
        yield* Effect.promise(() => store.apiTokens.revoke(token.id, revokedAt));
        recordSuccess(apiTokenRevoke, subject(principal, target, ancestry.orgId));
        return { id: token.id, revokedAt };
      }),
  }) satisfies ApiTokenHandlers;
