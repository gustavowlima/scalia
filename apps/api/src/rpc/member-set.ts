// member.set (T052, FR-029): adds a person to an organization or a project with a role, or changes their role there. The
// caller must manage the scope; the role rule is members/rules.ts canSetRole. A person added to a project must already be a
// member of its organization. Lives here, not in handlers.ts, which is over the file-size limit (AGENTS.md).
import { Forbidden, LastOwner, type MemberSetRequest, NotFound } from "@scalia/contracts";
import { Effect } from "effect";
import { memberSet } from "@/audit/actions";
import { recordSuccess } from "@/audit/record";
import { canSetRole } from "@/members/rules";
import { authorizeCall, deny, scopeTarget, subject } from "@/rpc/access";
import type { Principal } from "@/rpc/ports";
import type { MemberRecord, Scope, Store } from "@/rpc/store";

export const setMember = (store: Store, principal: Principal, payload: MemberSetRequest) =>
  Effect.gen(function* () {
    const scope: Scope = { scopeType: payload.scopeType, scopeId: payload.scopeId };
    const target = { type: "member", id: payload.userId };
    const ancestry = yield* Effect.promise(() => scopeTarget(store, scope));
    const grants = yield* authorizeCall(
      store,
      principal,
      "member.set",
      ancestry,
      memberSet,
      target,
    );
    const person = yield* Effect.promise(() => store.people.byId(payload.userId));
    if (person === undefined)
      return yield* Effect.fail(
        new NotFound({
          cause: `no person with id "${payload.userId}" has an account on this panel`,
          fix: "Ask the person to sign up first, then add them",
        }),
      );
    const orgScope: Scope = { scopeType: "org", scopeId: ancestry.orgId };
    if (
      scope.scopeType === "project" &&
      (yield* Effect.promise(() => store.members.find(orgScope, payload.userId))) === undefined
    )
      return yield* Effect.fail(
        new NotFound({
          cause: `"${payload.userId}" is not a member of the project's organization`,
          fix: "Add the person to the organization first, then to the project",
        }),
      );
    const members = yield* Effect.promise(() => store.members.list(scope));
    const current = members.find((member) => member.userId === payload.userId);
    const verdict = canSetRole({
      callerIsOwner: grants.some((grant) => grant.scopeType === "org" && grant.role === "owner"),
      owners: members.filter((member) => member.role === "owner").map((member) => member.userId),
      target: payload.userId,
      currentRole: current?.role,
      nextRole: payload.role,
    });
    if (!verdict.ok) {
      const refusal =
        current?.role === "owner" &&
        payload.role !== "owner" &&
        verdict.cause.includes("last owner")
          ? new LastOwner({ cause: verdict.cause, fix: verdict.fix })
          : new Forbidden({ cause: verdict.cause, fix: verdict.fix });
      return yield* deny(principal, memberSet, ancestry.orgId, target, refusal);
    }
    const record: MemberRecord = {
      id: current?.id ?? crypto.randomUUID(),
      userId: payload.userId,
      scopeType: scope.scopeType,
      scopeId: scope.scopeId,
      role: payload.role,
      ...(person.name === undefined ? {} : { name: person.name }),
    };
    yield* Effect.promise(() => store.members.put(record));
    recordSuccess(
      memberSet,
      subject(principal, target, ancestry.orgId),
      `role from=${current?.role ?? "none"} to=${payload.role}`,
    );
    return record;
  });
