import type { RestoreJob } from "@scalia/contracts";
import { useState } from "react";
import {
  Button,
  Callout,
  Dialog,
  DialogContent,
  ErrorNotice,
  Field,
  FlowShell,
  GroupLabel,
  Input,
  KeyValue,
  OperationPhases,
  RoleAction,
  RowGroup,
  WizardSteps,
} from "@/components";
import { formatPoint, type RecoveryState } from "@/features/databases/db-model";
import type { LinkTarget } from "@/lib/routes";
import { toUiError, type UiError } from "@/rpc/errors";

export type RestoreRow = typeof RestoreJob.Type;

// The phases of a restore (screens.md S14). The panel moves a job through them; this screen only shows where it is.
const PHASES = [
  { name: "pending", label: "Queued" },
  { name: "restoring", label: "Restoring the copy" },
  { name: "validating", label: "Checking the copy" },
  { name: "awaiting_confirmation", label: "Waiting for you to switch or discard" },
  { name: "switched", label: "Switched" },
] as const;

// A restore that is switched or discarded is finished; anything else is still running or waiting for a decision.
export const TERMINAL_RESTORE: ReadonlySet<string> = new Set(["switched", "discarded"]);

export type RestoreViewProps = {
  readonly databaseLabel: string;
  readonly crumbs: string;
  readonly back: LinkTarget;
  readonly recovery: RecoveryState;
  readonly restores: ReadonlyArray<RestoreRow> | undefined;
  readonly error?: UiError | undefined;
  readonly canManage: boolean;
  readonly onStart: (pointInTime: string) => Promise<void>;
  readonly onConfirm: (restoreId: string) => Promise<void>;
  readonly onDiscard: (restoreId: string) => Promise<void>;
};

// S14 Restore (DAatSGmFqG). A restore is a new copy at a point in time; production switches only after a confirmation
// (FR-052). A restore still running is resumed from the panel's list, never started a second time (US5 #5).
export function RestoreView(props: RestoreViewProps) {
  const {
    databaseLabel,
    crumbs,
    back,
    recovery,
    restores,
    canManage,
    onStart,
    onConfirm,
    onDiscard,
  } = props;
  const [at, setAt] = useState("");
  const [atError, setAtError] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<UiError | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState<RestoreRow | undefined>(undefined);

  const active = restores?.find((r) => !TERMINAL_RESTORE.has(r.status));
  const last = restores?.[0];
  const step =
    active === undefined
      ? last && TERMINAL_RESTORE.has(last.status)
        ? 3
        : 0
      : active.status === "awaiting_confirmation"
        ? 2
        : 1;

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailure(undefined);
    try {
      await work();
    } catch (cause) {
      setFailure(toUiError(cause));
    } finally {
      setBusy(false);
    }
  };

  const start = () => {
    const picked = Date.parse(at);
    if (Number.isNaN(picked)) {
      setAtError("Pick a date and time.");
      return;
    }
    if (
      recovery.kind === "ok" &&
      recovery.window.oldest !== null &&
      recovery.window.latest !== null
    ) {
      if (
        picked < Date.parse(recovery.window.oldest) ||
        picked > Date.parse(recovery.window.latest)
      ) {
        setAtError("Pick a time inside the recovery window.");
        return;
      }
    }
    setAtError(undefined);
    void attempt(() => onStart(new Date(picked).toISOString()));
  };

  const shownError = failure ?? props.error;
  const windowText =
    recovery.kind === "ok" && recovery.window.oldest !== null && recovery.window.latest !== null
      ? `From ${formatPoint(recovery.window.oldest)} to ${formatPoint(recovery.window.latest)}`
      : undefined;

  return (
    <FlowShell
      crumbs={crumbs}
      title={`Restore ${databaseLabel}`}
      back={back}
      steps={<WizardSteps steps={["Point in time", "Restore", "Confirm"]} at={step} />}
      actions={
        active?.status === "awaiting_confirmation" ? (
          <>
            <RoleAction allowed={canManage} need="admin">
              <Button
                tone="secondary"
                disabled={busy}
                onClick={() => void attempt(() => onDiscard(active.id))}
              >
                Discard
              </Button>
            </RoleAction>
            <RoleAction allowed={canManage} need="admin">
              <Button tone="primary" disabled={busy} onClick={() => setSwitching(active)}>
                Switch to restored copy
              </Button>
            </RoleAction>
          </>
        ) : undefined
      }
    >
      <div className="flex w-[640px] max-w-full flex-col gap-4">
        {shownError && <ErrorNotice error={shownError} />}

        {active !== undefined ? (
          <>
            <GroupLabel>Restore to {formatPoint(active.pointInTime)}</GroupLabel>
            <OperationPhases phases={PHASES} current={active.status} />
            {active.status === "awaiting_confirmation" && (
              <>
                <RowGroup>
                  <KeyValue label="Current">{databaseLabel} · live until you switch</KeyValue>
                  <KeyValue label="Restored copy">
                    data as of {formatPoint(active.pointInTime)}
                  </KeyValue>
                </RowGroup>
                <Callout tone="warning">
                  Switching points production at the restored copy. The current database is kept for
                  24 hours, then deleted.
                </Callout>
              </>
            )}
          </>
        ) : (
          <>
            {last !== undefined && TERMINAL_RESTORE.has(last.status) && (
              <Callout tone="info">
                {last.status === "switched"
                  ? "Switched. Production runs on the restored copy."
                  : "Discarded. The current database is unchanged."}
              </Callout>
            )}
            <Field
              id="restore-at"
              label="Restore to"
              hint={windowText ?? "Pick the minute to restore to."}
              error={atError}
            >
              <Input
                id="restore-at"
                type="datetime-local"
                value={at}
                onChange={(e) => setAt(e.target.value)}
              />
            </Field>
            <div>
              <RoleAction allowed={canManage} need="admin">
                <Button tone="primary" disabled={busy || restores === undefined} onClick={start}>
                  Start restore
                </Button>
              </RoleAction>
            </div>
          </>
        )}
      </div>

      <Dialog
        open={switching !== undefined}
        onOpenChange={(open) => !open && setSwitching(undefined)}
      >
        <DialogContent
          title="Switch production to the restored copy?"
          description="Every service in production starts using the restored copy. Writes made after the restore point are not in it."
          actions={
            <>
              <Button tone="ghost" onClick={() => setSwitching(undefined)}>
                Cancel
              </Button>
              <Button
                tone="primary"
                onClick={() => {
                  const target = switching;
                  setSwitching(undefined);
                  if (target) void attempt(() => onConfirm(target.id));
                }}
              >
                Switch production
              </Button>
            </>
          }
        />
      </Dialog>
    </FlowShell>
  );
}
