import { useQuery } from "@tanstack/react-query";
import { MembersView } from "@/features/settings/members-view";
import { type MemberRole, roleAtLeast, useMyRole, useOrgId, useSession } from "@/lib/scope";
import { call, type Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

// S17 Members: organization members (scope org). Changing them needs owner (FR-042); the panel refuses the last owner.
export function MembersScreen() {
  const orgId = useOrgId();
  const me = useSession()?.user.id;
  const role = useMyRole(orgId, undefined);
  const key = ["member.list", "org", orgId];
  const list = useQuery({
    ...rpcQuery(key, (panel: Panel) => panel["member.list"]({ scope: "org", id: orgId ?? "" })),
    enabled: orgId !== undefined,
    retry: false,
  });
  const setRole = rpcMutation(
    (panel: Panel, input: { userId: string; role: MemberRole }) =>
      panel["member.set"]({
        scopeType: "org",
        scopeId: orgId ?? "",
        userId: input.userId,
        role: input.role,
        idempotencyKey: crypto.randomUUID(),
      }),
    [key],
  );
  const remove = rpcMutation(
    (panel: Panel, userId: string) =>
      panel["member.remove"]({
        scopeType: "org",
        scopeId: orgId ?? "",
        userId,
        idempotencyKey: crypto.randomUUID(),
      }),
    [key],
  );
  return (
    <MembersView
      members={list.data}
      error={list.error ? toUiError(list.error) : undefined}
      me={me}
      canManage={roleAtLeast(role, "owner")}
      onSetRole={async (userId, next) => {
        await setRole({ userId, role: next });
      }}
      onRemove={async (userId) => {
        await remove(userId);
      }}
      onFind={(email) => call((panel) => panel["person.findByEmail"]({ email }))}
      onAdd={async (userId, next) => {
        await setRole({ userId, role: next });
      }}
    />
  );
}
