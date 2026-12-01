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
            <DeployProgress
              phase={active.phase}
              times={active.phaseTimes}
              keeping={serving?.number}
            />
          )}
          {failed !== undefined && (
            <FailedDeploy
              failed={failed.number}
              keeping={serving?.number}
              lines={failedLines.data?.slice(-20)}
              release={failed}
            />
          )}
          {releases.data.length === 0 && !running && (
            <NoRelease canDeploy={canDeploy} onDeploy={openDeploy} />
          )}
          {releases.data.length > 0 && (
            <>
              <GroupLabel>Service</GroupLabel>
              <ServiceFacts
                serving={serving}
                running={running}
                replicas={scope.service.replicas}
                address={auto?.host}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}

// The facts of the service (frames b_fFtJRYne, 46jL4UPz6C): the serving release, its state, the replicas the service
// asks for, the image and the automatic address.
export function ServiceFacts({
  serving,
  running,
  replicas,
  address,
}: {
  serving:
    | {
        readonly number: number;
        readonly imageDigest: string;
        readonly repository?: string | undefined;
      }
    | undefined;
  running: boolean;
  replicas: number;
  address: string | undefined;
}) {
  return (
    <dl className="flex flex-col overflow-hidden rounded-card border border-border bg-card">
      <Fact label="Serving" value={serving ? `Release ${serving.number}` : "Nothing yet"} />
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
      <Fact label="Replicas" value={replicas === 1 ? "1 replica" : `${replicas} replicas`} />
      {serving && (
        <Fact
          label="Image"
          value={
            <code
              className="font-mono"
              title={
                serving.repository === undefined
                  ? serving.imageDigest
                  : `${serving.repository}@${serving.imageDigest}`
              }
            >
              {imageName(serving)}
            </code>
          }
        />
      )}
      {address && <Fact label="Address" value={address} />}
    </dl>
  );
}

// b_fFtJRYne: "checkout-api@sha256:9f2c…a2b4c": the repository's last segment before the short digest, when known.
export const imageName = (release: {
  readonly imageDigest: string;
  readonly repository?: string | undefined;
}): string => {
  const name = release.repository?.split("/").at(-1);
  return name === undefined || name === ""
    ? shortDigest(release.imageDigest)
    : `${name}@${shortDigest(release.imageDigest)}`;
};

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 border-border px-4 py-2.5 not-last:border-b">
      <dt className="text-body text-text-muted">{label}</dt>
      <dd className="min-w-0 truncate text-body text-text">{value}</dd>
    </div>
  );
}
