import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components";
import { MembersView } from "@/features/settings/members-view";
import { type MemberRole, roleAtLeast, useMyRole, useOrgId, useSession } from "@/lib/scope";
import { call, type Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

const ORG = "org";

// S17 Members (FR-029): the organization's members, or one project's. Organization roles need an owner (FR-042), project roles
// an admin of the organization; the panel refuses the last owner and an owner change by a non-owner (members/rules.ts).
export function MembersScreen() {
  const orgId = useOrgId();
  const me = useSession()?.user.id;
  const role = useMyRole(orgId, undefined);
  const [selected, setSelected] = useState<string>(ORG);
  const projects = useQuery({
    ...rpcQuery(["project.list", orgId], (panel: Panel) =>
      panel["project.list"]({ orgId: orgId ?? "" }),
    ),
    enabled: orgId !== undefined,
    retry: false,
  });
  const scopeType = selected === ORG ? ("org" as const) : ("project" as const);
  const scopeId = selected === ORG ? (orgId ?? "") : selected;
  const key = ["member.list", scopeType, scopeId];
  const list = useQuery({
    ...rpcQuery(key, (panel: Panel) => panel["member.list"]({ scope: scopeType, id: scopeId })),
    enabled: orgId !== undefined,
    retry: false,
  });
  const setRole = rpcMutation(
    (panel: Panel, input: { userId: string; role: MemberRole }) =>
      panel["member.set"]({
        scopeType,
        scopeId,
        userId: input.userId,
        role: input.role,
        idempotencyKey: crypto.randomUUID(),
      }),
    [key],
  );
  const remove = rpcMutation(
    (panel: Panel, userId: string) =>
      panel["member.remove"]({
        scopeType,
        scopeId,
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
      canManage={roleAtLeast(role, scopeType === "org" ? "owner" : "admin")}
      scopePicker={
        <Select value={selected} onValueChange={setSelected}>
          <SelectTrigger aria-label="Members of" className="w-64">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ORG}>Organization</SelectItem>
            {(projects.data ?? []).map((p) => (
              <SelectItem key={p.id} value={p.id}>
                Project · {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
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
