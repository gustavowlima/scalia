import { Link } from "@tanstack/react-router";
import {
  Callout,
  Checkbox,
  ErrorNotice,
  Field,
  GroupLabel,
  Input,
  KeyValue,
  RowGroup,
  Segmented,
  SegmentedItem,
  Status,
} from "@/components";
import {
  type BackupFrequency,
  type DbRow,
  EXPIRY_PRESETS,
  FREQUENCIES,
  FREQUENCY_VALUES,
  formatPoint,
  type RecoveryState,
} from "@/features/databases/db-model";
import { StorageUnreachable } from "@/features/databases/storage-unreachable";
import { choiceOf } from "@/lib/choice";
import type { ProjectService } from "@/lib/project-services";
import { routes } from "@/lib/routes";

// The Backups tab (FR-027): full-copy frequency, expiry with a 1..365 check, and the recovery window.
export function BackupsTab({
  frequency,
  onFrequency,
  days,
  onDays,
  daysError,
  recovery,
  storageId,
  storage,
  preview,
}: {
  frequency: BackupFrequency;
  onFrequency: (value: BackupFrequency) => void;
  days: string;
  onDays: (value: string) => void;
  daysError: string | undefined;
  recovery: RecoveryState;
  storageId: string | null;
  // Absent from callers that have no list answer (it is optional on DatabaseSummary too).
  storage?: DbRow["backupStorage"];
  preview: boolean;
}) {
  // A const tuple of numbers widens to ReadonlyArray<number> by assignment; no cast needed.
  const presets: ReadonlyArray<number> = EXPIRY_PRESETS;
  const choice = presets.includes(Number(days)) ? days : "custom";
  return (
    <>
      <Field
        id="backup-frequency"
        label="Full copy every"
        hint="Changes in between are saved every 5 min."
      >
        <Segmented
          value={frequency}
          onValueChange={(v) => {
            const next = choiceOf(FREQUENCY_VALUES, v);
            if (next !== undefined) onFrequency(next);
          }}
          aria-label="Full copy every"
        >
          {FREQUENCIES.map((f) => (
            <SegmentedItem key={f.value} value={f.value}>
              {f.label}
            </SegmentedItem>
          ))}
        </Segmented>
      </Field>
      <Field
        id="backup-expiry"
        label="Backups expire after"
        hint="Older backups are deleted. It is also how far back you can restore."
        error={daysError}
      >
        <div className="flex flex-col gap-2">
          <Segmented
            value={choice}
            onValueChange={(v) => onDays(v === "custom" ? "" : v)}
            aria-label="Backups expire after"
          >
            {EXPIRY_PRESETS.map((d) => (
              <SegmentedItem key={d} value={String(d)}>
                {d} days
              </SegmentedItem>
            ))}
            <SegmentedItem value="custom">Custom</SegmentedItem>
          </Segmented>
          {choice === "custom" && (
            <Input
              id="backup-days"
              aria-label="Days"
              type="number"
              min={1}
              max={365}
              value={days}
              onChange={(e) => onDays(e.target.value)}
              className="w-[120px]"
            />
          )}
        </div>
      </Field>
      <GroupLabel>Recovery window</GroupLabel>
      <RecoveryRows recovery={recovery} />
      <GroupLabel>Where they are stored</GroupLabel>
      {storageId === null && preview ? (
        <Callout tone="info">
          This is a preview environment, so this database has no backups. Its data cannot be
          restored if it is lost.
        </Callout>
      ) : storageId === null ? (
        <Callout tone="warning">
          This database has no backup storage, so nothing is being copied.{" "}
          <Link {...routes.settingsStorage} className="text-primary-text underline">
            Open backup storage
          </Link>
        </Callout>
      ) : storage?.reachable === false ? (
        <StorageUnreachable storage={storage} />
      ) : (
        <Status tone="success">Backup storage connected</Status>
      )}
    </>
  );
}

// FR-027: the newest point, the last full copy and the oldest point you can restore to.
function RecoveryRows({ recovery }: { recovery: RecoveryState }) {
  if (recovery.kind === "loading") return <p className="text-small text-text-dim">Loading…</p>;
  if (recovery.kind === "error") return <ErrorNotice error={recovery.error} />;
  return (
    <RowGroup>
      <KeyValue label="Latest recovery point">{formatPoint(recovery.window.latest)}</KeyValue>
      <KeyValue label="Last full copy">{formatPoint(recovery.window.lastFull)}</KeyValue>
      <KeyValue label="Oldest recovery point">{formatPoint(recovery.window.oldest)}</KeyValue>
    </RowGroup>
  );
}

// The Connect tab (FR-056, C-13): the tunnel toggle and the services linked to this database. A linked service gets
// DATABASE_URL with its own user and password from the panel; the password never reaches this screen. Only services of
// the same project can be linked (database.update refuses the rest).
export function ConnectTab({
  tunnel,
  onTunnel,
  services,
  consumers,
  onConsumers,
  disabled,
}: {
  tunnel: boolean;
  onTunnel: (on: boolean) => void;
  services: ReadonlyArray<ProjectService>;
  consumers: ReadonlyArray<string>;
  onConsumers: (ids: ReadonlyArray<string>) => void;
  disabled: boolean;
}) {
  const toggle = (id: string, on: boolean) =>
    onConsumers(on ? [...consumers, id] : consumers.filter((c) => c !== id));
  return (
    <>
      <Field
        id="reach"
        label="Reach from outside"
        hint="Off: only services in this project can connect. On: connect from your laptop through the Scalia CLI tunnel."
      >
        <Segmented
          value={tunnel ? "tunnel" : "private"}
          onValueChange={(v) => onTunnel(v === "tunnel")}
          aria-label="Reach from outside"
        >
          <SegmentedItem value="private">Private</SegmentedItem>
          <SegmentedItem value="tunnel">CLI tunnel</SegmentedItem>
        </Segmented>
      </Field>
      <GroupLabel>Services that use this database</GroupLabel>
      {services.length === 0 ? (
        <Callout tone="info">
          No services in this project yet. Create a service, then link it here.
        </Callout>
      ) : (
        <RowGroup>
          {services.map((service) => (
            <KeyValue key={service.id} label={`${service.name} · ${service.env}`}>
              <Checkbox
                aria-label={`Link ${service.name} in ${service.env}`}
                checked={consumers.includes(service.id)}
                disabled={disabled}
                onCheckedChange={(on) => toggle(service.id, on === true)}
              />
            </KeyValue>
          ))}
        </RowGroup>
      )}
    </>
  );
}

// The Database tab: what the database is. The name is not part of the panel's record yet, so it is not shown.
export function DatabaseTab({ db }: { db: DbRow }) {
  return (
    <RowGroup>
      <KeyValue label="Engine and version">PostgreSQL {db.version}</KeyValue>
      <KeyValue label="Size">{db.sizeClass}</KeyValue>
      <KeyValue label="Status">{db.status}</KeyValue>
    </RowGroup>
  );
}

// The Scale tab: the size is shown and not changed here. Resizing is a database operation with a restart, which the panel
// does not run yet (D-DB1); database.update answers NotImplemented for a size, so it is not sent.
export function ScaleTab({ db }: { db: DbRow }) {
  return (
    <>
      <RowGroup>
        <KeyValue label="Current size">{db.sizeClass}</KeyValue>
      </RowGroup>
      <Callout tone="info">
        Resizing is not available yet: it restarts the database, and the panel does not run that
        operation in this version. The database keeps its current size.
      </Callout>
    </>
  );
}
