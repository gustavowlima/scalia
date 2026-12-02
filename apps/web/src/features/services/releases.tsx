import type { DeployRollbackRequest } from "@scalia/contracts";
import { IconPackage } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Badge, Button, Callout, EmptyState, ErrorNotice, RoleAction, Status } from "@/components";
import { isRollingBack } from "@/features/services/phases";
import { ServiceShell, type ShellContext } from "@/features/services/service-shell";
import { roleAtLeast, type ServiceScope, useMyRole } from "@/lib/scope";
import { dayTime, exactTime } from "@/lib/when";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

export type ReleaseRow = {
  readonly number: number;
  readonly imageDigest: string;
  readonly status: string;
  // specs/web-closing FR-005: absent for releases the panel has no time or author for.
  readonly createdAt?: string | undefined;
  readonly author?: string | undefined;
};

// The frame's meta: "sha256:9f2c41e8 · today 14:02 · Gustavo Lima", leaving out what the release does not carry. The
// full digest is the title of the row's meta.
// A failed release names what happened in place of its author, as the frame does.
export const releaseMeta = (release: ReleaseRow, now?: number): string =>
  [
    release.imageDigest.slice(0, "sha256:".length + 8),
    release.createdAt === undefined ? undefined : dayTime(release.createdAt, now),
    release.status === "failed" ? "health check failed, rolled back" : release.author,
  ]
    .filter((part) => part !== undefined)
    .join(" · ");

// S08 (FR-012, D-5): the last retained releases; a row not serving can be rolled back to. Rollback needs deployer+.
export function ReleasesView({
  releases,
  canRollback,
  rollingBack,
  refusal,
  onRollback,
}: {
  releases: ReadonlyArray<ReleaseRow>;
  canRollback: boolean;
  rollingBack?: { readonly to?: number | undefined } | undefined;
  refusal?: UiError | undefined;
  onRollback: (releaseNumber: number) => void;
}) {
  if (releases.length === 0) {
    return (
      <EmptyState
        icon={<IconPackage size={20} stroke={1.8} />}
        title="No release retained"
        hint="Publish an image by digest to create the first release."
      />
    );
  }
  const busy = rollingBack !== undefined;
  return (
    <div className="flex flex-col gap-3 pt-3">
      <p className="px-1 text-small text-text-muted">
        The last 10 releases are kept. Roll back to any of them.
      </p>
      {refusal && <ErrorNotice error={refusal} />}
      {rollingBack && (
        <Callout tone="danger">
          {rollingBack.to === undefined
            ? "Rolling back."
            : `Rolling back to release ${rollingBack.to}.`}{" "}
          The release that keeps serving stays up until the rollback finishes.
        </Callout>
      )}
      <ul className="overflow-hidden rounded-card border border-border bg-card">
        {/* f66DDNgxkW: newest first. */}
        {[...releases]
          .sort((a, b) => b.number - a.number)
          .map((release) => (
            <li
              key={release.number}
              className="flex min-h-14 items-center gap-3 border-border px-4 py-2.5 not-last:border-b"
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-fill-faint text-[11px] font-semibold text-text-muted">
                {release.number}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-body font-semibold">Release {release.number}</span>
                <span
                  className="truncate text-small text-text-muted"
                  title={
                    release.createdAt === undefined
                      ? release.imageDigest
                      : `${release.imageDigest} · ${exactTime(release.createdAt)}`
                  }
                >
                  {releaseMeta(release)}
                </span>
              </span>
              <ReleaseState status={release.status} />
              {canBeRolledBack(release.status) && (
                <RoleAction allowed={canRollback} need="deployer">
                  <Button
                    size="xs"
                    tone="secondary"
                    disabled={busy}
                    onClick={() => onRollback(release.number)}
                  >
                    Roll back
                  </Button>
                </RoleAction>
              )}
            </li>
          ))}
      </ul>
    </div>
  );
}

// A release that failed or never went live is not a rollback target; the one serving has nothing to roll back to.
const canBeRolledBack = (status: string): boolean => status === "superseded";

function ReleaseState({ status }: { status: string }) {
  if (status === "live") return <Badge>Serving</Badge>;
  if (status === "failed") return <Badge tone="danger">Failed</Badge>;
  if (status === "deploying") return <Status tone="primary">Deploying</Status>;
  if (status === "pending") return <Status tone="muted">Queued</Status>;
  return null;
}

// The releases screen: reads release.list, rolls back with deploy.rollback, follows the operation it started.
export function ServiceReleases({ scope }: { scope: ServiceScope }) {
  return (
    <ServiceShell scope={scope} current="releases">
      {({ active }) => <ReleasesBody scope={scope} active={active} />}
    </ServiceShell>
  );
}

function ReleasesBody({ scope, active }: { scope: ServiceScope; active: ShellContext["active"] }) {
  const serviceId = scope.service.id;
  const releases = useQuery(
    rpcQuery(["release.list", serviceId], (panel: Panel) => panel["release.list"]({ serviceId })),
  );
  const role = useMyRole(scope.orgId, scope.project.id);
  const [target, setTarget] = useState<number | undefined>(undefined);
  const [refusal, setRefusal] = useState<UiError | undefined>(undefined);
  const rollback = rpcMutation(
    (panel: Panel, input: DeployRollbackRequest) => panel["deploy.rollback"](input),
    [
      ["operation.list", serviceId],
      ["release.list", serviceId],
    ],
  );

  const rollingBack =
    active !== undefined && (active.kind === "rollback" || isRollingBack(active.phase))
      ? { to: target }
      : undefined;

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-2.5 pb-[22px]">
      {releases.isPending && (
        <p className="py-10 text-center text-body text-text-muted">Loading releases…</p>
      )}
      {releases.isError && <ErrorNotice error={toUiError(releases.error)} />}
      {releases.isSuccess && (
        <ReleasesView
          releases={releases.data}
          canRollback={roleAtLeast(role, "deployer")}
          rollingBack={rollingBack}
          refusal={refusal}
          onRollback={async (releaseNumber) => {
            setTarget(releaseNumber);
            setRefusal(undefined);
            try {
              await rollback({
                serviceId,
                releaseNumber,
                idempotencyKey: globalThis.crypto.randomUUID(),
              });
            } catch (error) {
              setRefusal(toUiError(error));
            }
          }}
        />
      )}
    </div>
  );
}
