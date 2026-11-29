import { useQuery } from "@tanstack/react-query";
import type { Effect } from "effect";
import { useState } from "react";
import type { ChartState } from "@/features/servers/detail/server-detail-view";
import { ServerDetailView } from "@/features/servers/detail/server-detail-view";
import type { Range, Series, VmAction } from "@/features/servers/detail/server-model";
import { roleAtLeast, useMyRole, useOrgId } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

// One panel procedure per server action (each takes { vmId, idempotencyKey }, FR-014). Typed per action, so the
// union of the six procedures never has to unify.
type ActionInput = { readonly vmId: string; readonly idempotencyKey: string };
const SEND: Record<
  VmAction,
  (panel: Panel, input: ActionInput) => Effect.Effect<unknown, unknown>
> = {
  cordon: (panel, input) => panel["vm.cordon"](input),
  uncordon: (panel, input) => panel["vm.uncordon"](input),
  drain: (panel, input) => panel["vm.drain"](input),
  maintenance: (panel, input) => panel["vm.maintenance"](input),
  maintenanceExit: (panel, input) => panel["vm.maintenanceExit"](input),
  decommission: (panel, input) => panel["vm.decommission"](input),
};

// metrics.query (scope server) sums the VM's replicas; without a metrics store it answers a Conflict, which the chart shows.
const useServerMetric = (
  vmId: string,
  series: Series,
  range: Range,
  enabled: boolean,
): ChartState => {
  const query = useQuery({
    ...rpcQuery(["metrics.query", vmId, series, range], (panel: Panel) =>
      panel["metrics.query"]({ scope: "server", vmId, series, range }),
    ),
    enabled,
    retry: false,
  });
  if (query.error) return { kind: "error", error: toUiError(query.error) };
  if (query.data === undefined) return { kind: "loading" };
  return {
    kind: "ok",
    points: query.data.map((p) => ({ at: Date.parse(p.at), value: p.value })),
  };
};

// S16 Server detail. Reads vm.get and the three resource series; runs the server actions the caller's role allows.
export function ServerDetailScreen({ serverId }: { serverId: string }) {
  const orgId = useOrgId();
  const role = useMyRole(orgId, undefined);
  const [range, setRange] = useState<Range>("24h");
  const vm = useQuery({
    ...rpcQuery(["vm.get", serverId], (panel: Panel) => panel["vm.get"]({ vmId: serverId })),
    enabled: orgId !== undefined,
    retry: false,
  });
  const ready = vm.data !== undefined;
  const services = useQuery({
    ...rpcQuery(["vm.services", serverId], (panel: Panel) =>
      panel["vm.services"]({ vmId: serverId }),
    ),
    enabled: ready,
    retry: false,
  });
  const cpu = useServerMetric(serverId, "cpu", range, ready);
  const memory = useServerMetric(serverId, "memory", range, ready);
  const diskWrites = useServerMetric(serverId, "io_write", range, ready);
  const act = rpcMutation(
    (panel: Panel, action: VmAction) =>
      SEND[action](panel, { vmId: serverId, idempotencyKey: crypto.randomUUID() }),
    [
      ["vm.get", serverId],
      ["vm.services", serverId],
      ["vm.list", orgId],
    ],
  );
  const failed = vm.error ? toUiError(vm.error) : undefined;
  return (
    <ServerDetailView
      vm={vm.data}
      missing={failed?.tag === "NotFound"}
      error={failed && failed.tag !== "NotFound" ? failed : undefined}
      canManage={roleAtLeast(role, "admin")}
      range={range}
      onRange={setRange}
      metrics={{ cpu, memory, io_write: diskWrites }}
      services={services.data}
      servicesError={services.error ? toUiError(services.error) : undefined}
      onAct={async (action) => {
        await act(action);
      }}
    />
  );
}
