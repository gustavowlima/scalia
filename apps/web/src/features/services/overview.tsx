import { useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { ErrorNotice, GroupLabel, Status } from "@/components";
import {
  DeployProgress,
  FailedDeploy,
  NoRelease,
  shortDigest,
} from "@/features/services/deploy-view";
import { isOperationOver } from "@/features/services/phases";
import { ServiceShell, type ShellContext } from "@/features/services/service-shell";
import type { ServiceScope } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcQuery } from "@/rpc/query";

// S07 Service overview (b_fFtJRYne). Reads the releases and the domain; follows the running operation after a
// reload (FR-013, C-05). Deploy is one primary action in the header; configuration opens the drawer.
export function ServiceOverview({ scope }: { scope: ServiceScope }) {
  return (
    <ServiceShell scope={scope} current="overview">
      {(shell) => <OverviewBody scope={scope} {...shell} />}
    </ServiceShell>
  );
}

function OverviewBody({
  scope,
  active,
  canDeploy,
  openDeploy,
}: { scope: ServiceScope } & ShellContext) {
  const serviceId = scope.service.id;
  const releases = useQuery(
    rpcQuery(["release.list", serviceId], (panel: Panel) => panel["release.list"]({ serviceId })),
  );
  const domains = useQuery(
    rpcQuery(["domain.list", serviceId], (panel: Panel) => panel["domain.list"]({ serviceId })),
  );

  const serving = releases.data?.find((r) => r.status === "live");
  const running = active !== undefined && !isOperationOver(active.phase);
  const auto = domains.data?.find((d) => d.kind === "auto");
  // FR-059: the newest release failed (its deploy was rolled back); its replicas' last lines explain why.
  const newest = releases.data?.reduce<(typeof releases.data)[number] | undefined>(
    (top, r) => (top === undefined || r.number > top.number ? r : top),
    undefined,
  );
  const failed = !running && newest?.status === "failed" ? newest : undefined;
  const failedLines = useQuery({
    ...rpcQuery(["logs.query", serviceId, failed?.number], (panel: Panel) =>
      panel["logs.query"]({ serviceId, releaseNumber: failed?.number ?? 0 }),
    ),
    enabled: failed !== undefined,
  });

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-2.5 pb-[22px]">
      {releases.isPending && (
        <p className="py-10 text-center text-body text-text-muted">Loading…</p>
      )}
      {releases.isError && <ErrorNotice error={toUiError(releases.error)} />}
      {releases.isSuccess && (
        <>
          {running && active !== undefined && (
            <DeployProgress phase={active.phase} keeping={serving?.number} />
          )}
          {failed !== undefined && (
            <FailedDeploy
              failed={failed.number}
              keeping={serving?.number}
              lines={failedLines.data?.slice(-20)}
            />
          )}
          {releases.data.length === 0 && !running && (
            <NoRelease canDeploy={canDeploy} onDeploy={openDeploy} />
          )}
          {releases.data.length > 0 && (
            <>
              <GroupLabel>Service</GroupLabel>
              <dl className="flex flex-col overflow-hidden rounded-card border border-border bg-card">
                <Fact
                  label="Serving"
                  value={serving ? `Release ${serving.number}` : "Nothing yet"}
                />
                <Fact
                  label="State"
                  value={
                    running ? (
                      <Status tone="primary">Converging</Status>
                    ) : serving ? (
                      <Status tone="success">Live</Status>
                    ) : (
                      <Status tone="muted">Not serving</Status>
                    )
                  }
                />
                {serving && (
                  <Fact
                    label="Image"
                    value={<code className="font-mono">{shortDigest(serving.imageDigest)}</code>}
                  />
                )}
                {auto && <Fact label="Address" value={auto.host} />}
              </dl>
            </>
          )}
        </>
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 border-border px-4 py-2.5 not-last:border-b">
      <dt className="text-body text-text-muted">{label}</dt>
      <dd className="min-w-0 truncate text-body text-text">{value}</dd>
    </div>
  );
}
