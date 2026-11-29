import { useQuery } from "@tanstack/react-query";
import { ServersView } from "@/features/servers/servers-view";
import { roleAtLeast, useMyRole, useOrgId } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

// S15 Servers: reads vm.list for the signed-in organization and creates registration tokens (owner or admin, FR-028).
export function ServersScreen() {
  const orgId = useOrgId();
  const role = useMyRole(orgId, undefined);
  const list = useQuery({
    ...rpcQuery(["vm.list", orgId], (panel: Panel) => panel["vm.list"]({ orgId: orgId ?? "" })),
    enabled: orgId !== undefined,
    retry: false,
  });
  const createToken = rpcMutation(
    (
      panel: Panel,
      input: { roles: ReadonlyArray<string>; expiresAt: string; idempotencyKey: string },
    ) =>
      panel["vm.createRegistrationToken"]({
        orgId: orgId ?? "",
        roles: [...input.roles],
        expiresAt: input.expiresAt,
        idempotencyKey: input.idempotencyKey,
      }),
    [["vm.list", orgId]],
  );
  return (
    <ServersView
      vms={list.data}
      error={list.error ? toUiError(list.error) : undefined}
      canManage={roleAtLeast(role, "admin")}
      onCreateToken={createToken}
    />
  );
}
