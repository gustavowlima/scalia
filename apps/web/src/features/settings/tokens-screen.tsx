import { useQuery } from "@tanstack/react-query";
import { type TokenInput, TokensView } from "@/features/settings/tokens-view";
import { roleAtLeast, useMyRole, useOrgId, useSession } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

// S18 API tokens. Admins list every token of the organization; anyone else lists only their own (FR-043).
export function TokensScreen() {
  const orgId = useOrgId();
  const me = useSession()?.user.id;
  const admin = roleAtLeast(useMyRole(orgId, undefined), "admin");
  const key = ["apiToken.list", orgId, admin ? "all" : me];
  const tokens = useQuery({
    ...rpcQuery(key, (panel: Panel) => panel["apiToken.list"](admin ? {} : { owner: me ?? "" })),
    enabled: orgId !== undefined && me !== undefined,
    retry: false,
  });
  const projects = useQuery({
    ...rpcQuery(["project.list", orgId], (panel: Panel) =>
      panel["project.list"]({ orgId: orgId ?? "" }),
    ),
    enabled: orgId !== undefined,
    retry: false,
  });
  const create = rpcMutation(
    (panel: Panel, input: TokenInput) =>
      panel["apiToken.create"]({
        name: input.name,
        scopeType: input.scopeType,
        // The organization scope names the organization itself; a project scope names the chosen project.
        scopeId: input.scopeType === "org" ? (orgId ?? "") : input.scopeId,
        role: input.role,
        expiresAt: input.expiresAt,
        idempotencyKey: input.idempotencyKey,
      }),
    [["apiToken.list"]],
  );
  const revoke = rpcMutation(
    (panel: Panel, tokenId: string) =>
      panel["apiToken.revoke"]({ tokenId, idempotencyKey: crypto.randomUUID() }),
    [["apiToken.list"]],
  );
  return (
    <TokensView
      tokens={tokens.data}
      error={tokens.error ? toUiError(tokens.error) : undefined}
      projects={(projects.data ?? []).map((p) => ({ id: p.id, name: p.name }))}
      onCreate={create}
      onRevoke={async (tokenId) => {
        await revoke(tokenId);
      }}
    />
  );
}
