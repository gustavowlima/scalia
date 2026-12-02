import type { Vm, VmService } from "@scalia/contracts";
import { IconServer2 } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import {
  AppShell,
  Button,
  Callout,
  Dialog,
  DialogContent,
  EmptyState,
  ErrorNotice,
  GroupLabel,
  Input,
  ListRow,
  RoleAction,
  RowGroup,
  Segmented,
  SegmentedItem,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components";
// AreaChart is not exported from "@/components" yet (the lead adds it to index.ts).
import { AreaChart, type ChartPoint } from "@/components/area-chart";
import {
  actionsFor,
  agoText,
  effectiveState,
  RANGE_MS,
  RANGES,
  type Range,
  type Series,
  serverHealth,
  type VmAction,
} from "@/features/servers/detail/server-model";
import { choiceOf } from "@/lib/choice";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { toUiError, type UiError } from "@/rpc/errors";

export type VmRow = typeof Vm.Type;
export type VmServiceRow = typeof VmService.Type;
export type ChartState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly error: UiError }
  | { readonly kind: "ok"; readonly points: ReadonlyArray<ChartPoint> };

export type ServerDetailProps = {
  readonly vm: VmRow | undefined;
  readonly missing: boolean;
  readonly canManage: boolean;
  readonly range: Range;
  readonly onRange: (range: Range) => void;
  readonly metrics: Record<Series, ChartState>;
  readonly onAct: (action: VmAction) => Promise<void>;
  // A read that failed for another reason than "not found": cause and fix, never a stack trace.
  readonly error?: UiError | undefined;
  // The services placed on this server (vm.services), and why they could not be read.
  readonly services?: ReadonlyArray<VmServiceRow> | undefined;
  readonly servicesError?: UiError | undefined;
};

const DOT = {
  success: "bg-success",
  primary: "bg-primary",
  warning: "bg-warning",
  danger: "bg-danger",
  muted: "bg-text-dim",
} as const;

const SERIES: ReadonlyArray<{ key: Series; label: string }> = [
  { key: "cpu", label: "CPU" },
  { key: "memory", label: "Memory" },
  { key: "io_write", label: "Disk writes" },
];

const shellOf = (title: string, children: ReactNode) => (
  <AppShell current="servers" crumbs="Servers" title={title} width="wide">
    {children}
  </AppShell>
);

// S16 Server (RNa8cYeYcG, 9MrOHcyenO, _iGzI9Ho-S). The panel's state decides every word; actions need owner or admin.
export function ServerDetailView(props: ServerDetailProps) {
  const { vm, missing, canManage, range, onRange, metrics, onAct, error, services, servicesError } =
    props;
  const shared = sharedChartError(metrics);
  const [failure, setFailure] = useState<{ action: VmAction; error: UiError } | undefined>(
    undefined,
  );
  const [busy, setBusy] = useState<VmAction | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [tab, setTab] = useState("overview");
  const [filter, setFilter] = useState("");

  if (missing) {
    return shellOf(
      "Server",
      <EmptyState
        icon={<IconServer2 size={22} stroke={1.8} />}
        title="Server not found"
        hint="Check the name in Servers. It may have been removed."
        action={
          <Link {...routes.servers} className="text-small text-primary-text no-underline">
            Back to servers
          </Link>
        }
      />,
    );
  }
  if (error) return shellOf(vm?.name ?? "Server", <ErrorNotice error={error} />);
  if (vm === undefined)
    return shellOf("Server", <p className="px-1 text-body text-text-muted">Loading server…</p>);

  const run = async (action: VmAction) => {
    setBusy(action);
    setFailure(undefined);
    try {
      await onAct(action);
    } catch (cause) {
      setFailure({ action, error: toUiError(cause) });
    } finally {
      setBusy(undefined);
    }
  };
  const pick = (action: VmAction) => {
    if (action === "decommission") setConfirming(true);
    else void run(action);
  };
  // The state the screen shows: the panel's, or "not answering" when the last contact is older than 60 s.
  const state = effectiveState(vm.state, vm.lastSeenAt, Date.now());
  const allowed = actionsFor(state);
  const health = serverHealth(state);
  // The drain preview from vm.services: a service that cannot move has nowhere else to run (`movable` false).
  const blocked = (services ?? []).filter((service) => service.movable === false);
  const blockedLabel = `${blocked.length} ${blocked.length === 1 ? "service" : "services"}`;
  const facts = [
    vm.lastSeenAt ? `Last contact ${agoText(vm.lastSeenAt, Date.now())}` : undefined,
    services === undefined
      ? undefined
      : `${services.length} ${services.length === 1 ? "service" : "services"}`,
    // T047: from the last boot report.
    vm.bootedAt ? `Up ${uptimeText(vm.bootedAt, Date.now())}` : undefined,
    vm.capacity ? capacityText(vm.capacity) : undefined,
    vm.address ? `Mesh address ${vm.address}` : undefined,
  ].filter((fact) => fact !== undefined);

  const act = (action: VmAction, label: string, title: string, desc: string, danger = false) => (
    <ListRow
      title={title}
      desc={desc}
      trailing={
        <RoleAction allowed={canManage} need="owner or admin">
          <Button
            size="xs"
            tone={danger ? "danger" : "secondary"}
            disabled={busy !== undefined}
            onClick={() => pick(action)}
          >
            {label}
          </Button>
        </RoleAction>
      }
    />
  );

  return shellOf(
    vm.name,
    <>
      <Tabs value={tab} onValueChange={setTab} className="flex flex-col gap-2.5">
        <TabsList aria-label="Server views">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="services" pending={blocked.length > 0 || failure?.action === "drain"}>
            Services
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="flex flex-col gap-2.5">
          <div className="flex items-center gap-3.5 rounded-card bg-card px-4.5 py-4 shadow-[inset_0_0_0_1px_var(--color-border)]">
            <span className={cn("size-2.5 shrink-0 rounded-full", DOT[health.tone])} aria-hidden />
            <div className="flex flex-col gap-0.5">
              <b className="text-title font-semibold">{health.title}</b>
              <span className="text-small text-text-muted">{health.sentence}</span>
              {facts.length > 0 && (
                <span className="text-small text-text-dim">{facts.join(" · ")}</span>
              )}
            </div>
          </div>
          {failure && <ErrorNotice error={failure.error} />}
          {failure === undefined && blocked.length > 0 && (
            <Callout
              tone="danger"
              action={
                <Button size="xs" tone="secondary" onClick={() => setTab("services")}>
                  See blocking services
                </Button>
              }
            >
              Move services off is blocked: {blockedLabel} have nowhere else to run.{" "}
              {blocked[0]?.moveBlock?.fix}
            </Callout>
          )}

          <GroupLabel
            end={
              <Segmented
                value={range}
                onValueChange={(v) => {
                  const next = choiceOf(RANGES, v);
                  if (next !== undefined) onRange(next);
                }}
                aria-label="Chart range"
              >
                <SegmentedItem value="1h">1 h</SegmentedItem>
                <SegmentedItem value="24h">24 h</SegmentedItem>
                <SegmentedItem value="7d">7 d</SegmentedItem>
              </Segmented>
            }
          >
            Resources
          </GroupLabel>
          {shared !== undefined && <ErrorNotice error={shared} />}
          <div className="grid grid-cols-3 gap-2.5">
            {SERIES.map(({ key, label }) => (
              <div
                key={key}
                className="flex min-w-0 flex-col gap-2 rounded-card bg-card p-3.5 shadow-[inset_0_0_0_1px_var(--color-border)]"
              >
                <span className="text-small text-text-muted">{label}</span>
                <MetricChart
                  label={label}
                  range={range}
                  state={metrics[key]}
                  quiet={shared !== undefined}
                />
              </div>
            ))}
          </div>

          <div className="mt-1 grid grid-cols-[minmax(0,1fr)_300px] items-start gap-4">
            <div className="flex min-w-0 flex-col gap-2">
              <GroupLabel>Components</GroupLabel>
              <RowGroup>
                <ListRow
                  title="Scalia agent"
                  desc="Applies deploys and edge config"
                  trailing={<VersionText value={vm.versions?.agent} />}
                />
                <ListRow
                  title="Edge (Caddy)"
                  desc="Managed by the agent"
                  trailing={<VersionText value={vm.versions?.edge} />}
                />
                <ListRow
                  title="Docker"
                  desc="Podman, the container runtime"
                  trailing={<VersionText value={vm.versions?.docker} />}
                />
              </RowGroup>
            </div>
            <div className="flex flex-col gap-2">
              <GroupLabel>What you can do</GroupLabel>
              <RowGroup>
                {allowed.pause &&
                  act("cordon", "Pause", "Pause new deploys", "New deploys go to other servers")}
                {allowed.resume &&
                  act("uncordon", "Resume", "Resume new deploys", "New deploys can come back here")}
                {allowed.drain &&
                  (blocked.length > 0
                    ? act("drain", "Try again", "Move services off", `Blocked by ${blockedLabel}`)
                    : act("drain", "Move", "Move services off", "Before maintenance or removal"))}
                {allowed.maintenance &&
                  act(
                    "maintenance",
                    "Start",
                    "Maintenance",
                    "Keeps the server out of use while you work on it",
                  )}
                {allowed.leaveMaintenance &&
                  act(
                    "maintenanceExit",
                    "Leave",
                    "Leave maintenance",
                    "Puts the server back in use",
                  )}
                {allowed.decommission &&
                  act(
                    "decommission",
                    "Decommission",
                    "Decommission",
                    "Removes the server. It cannot connect again.",
                    true,
                  )}
              </RowGroup>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="services" className="flex flex-col gap-2.5">
          {failure?.action === "drain" ? (
            <>
              <GroupLabel>Move services off is blocked</GroupLabel>
              <ErrorNotice error={failure.error} />
            </>
          ) : null}
          {servicesError && <ErrorNotice error={servicesError} />}
          {services === undefined && servicesError === undefined && (
            <p className="px-1 text-body text-text-muted">Loading services…</p>
          )}
          {services !== undefined && services.length === 0 && (
            <EmptyState
              icon={<IconServer2 size={20} stroke={1.8} />}
              title="No services on this server"
              hint="Services placed here appear in this list once a deploy lands on it."
            />
          )}
          {services !== undefined && services.length > 0 && (
            <>
              <Input
                aria-label="Filter services"
                placeholder="Filter services"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                className="max-w-[280px]"
              />
              <ServiceGroup
                label="Blocks the move"
                rows={services.filter((s) => s.movable === false && matches(s.name, filter))}
                blocked
              />
              <ServiceGroup
                label="Can move"
                rows={services.filter((s) => s.movable !== false && matches(s.name, filter))}
              />
            </>
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent
          title={`Decommission ${vm.name}?`}
          description="The server stops taking work and cannot connect again. This cannot be undone."
          actions={
            <>
              <Button tone="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                tone="danger"
                onClick={() => {
                  setConfirming(false);
                  void run("decommission");
                }}
              >
                Yes, decommission
              </Button>
            </>
          }
        />
      </Dialog>
    </>,
  );
}

const matches = (name: string, filter: string) =>
  name.toLowerCase().includes(filter.trim().toLowerCase());

// Replicas here, as the frame has it: "2 of 3" when the panel reports every replica, else the count here.
const replicasText = (service: VmServiceRow) =>
  service.totalReplicas === undefined
    ? `${service.replicas} ${service.replicas === 1 ? "replica" : "replicas"} here`
    : `${service.replicas} of ${service.totalReplicas}`;

const SERVICE_COLUMNS = "grid grid-cols-[180px_96px_150px] items-center gap-3 text-small";

// One group of the Services tab: service, project / environment, replicas here, and the drain preview's status.
function ServiceGroup({
  label,
  rows,
  blocked = false,
}: {
  readonly label: string;
  readonly rows: ReadonlyArray<VmServiceRow>;
  readonly blocked?: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <GroupLabel>{`${label} · ${rows.length}`}</GroupLabel>
      {blocked && (
        <div className="flex items-center justify-between gap-3 px-4 text-small text-text-dim">
          <span>Service</span>
          <div className={SERVICE_COLUMNS}>
            <span>Project / environment</span>
            <span>Replicas here</span>
            <span>Status</span>
          </div>
        </div>
      )}
      <RowGroup>
        {rows.map((service) => (
          <ListRow
            key={service.serviceId}
            title={service.name}
            desc={blocked ? service.moveBlock?.cause : undefined}
            trailing={
              <div className={SERVICE_COLUMNS}>
                <span className="truncate text-text-muted">
                  {service.project !== undefined && service.environment !== undefined
                    ? `${service.project} / ${service.environment}`
                    : "—"}
                </span>
                <span className="font-mono text-text-muted">{replicasText(service)}</span>
                <span
                  className={cn(
                    "flex items-center gap-1.5",
                    blocked ? "text-danger" : "text-text-muted",
                  )}
                >
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      blocked ? "bg-danger" : "bg-text-dim",
                    )}
                    aria-hidden
                  />
                  {blocked
                    ? "Blocks the move"
                    : service.movable === true
                      ? "Can move"
                      : "Preview not sent"}
                </span>
              </div>
            }
          />
        ))}
      </RowGroup>
    </div>
  );
}

// A component version, or a dash when the agent has not reported it yet.
function VersionText({ value }: { value: string | null | undefined }) {
  return <span className="font-mono">{value ?? "—"}</span>;
}

// The one error every chart failed with (the same cause and fix), so the page says it once and the cards keep their place.
const sharedChartError = (metrics: Record<Series, ChartState>): UiError | undefined => {
  const states = SERIES.map(({ key }) => metrics[key]);
  const first = states[0];
  if (first?.kind !== "error") return undefined;
  const same = states.every(
    (s) =>
      s.kind === "error" && s.error.cause === first.error.cause && s.error.fix === first.error.fix,
  );
  return same ? first.error : undefined;
};

function MetricChart({
  label,
  range,
  state,
  quiet,
}: {
  label: string;
  range: Range;
  state: ChartState;
  quiet: boolean;
}) {
  if (state.kind === "loading") return <p className="text-small text-text-dim">Loading…</p>;
  if (state.kind === "error")
    return quiet ? (
      <p className="text-small text-text-dim">No data</p>
    ) : (
      <ErrorNotice error={state.error} />
    );
  const now = Date.now();
  return (
    <AreaChart
      series={[{ label, points: state.points }]}
      range={{ from: now - RANGE_MS[range], to: now }}
      yMax={100}
      limit={60}
      limitLabel="alert at 60%"
      format={(v) => `${Math.round(v)}%`}
      ariaLabel={`${label} over ${range}`}
    />
  );
}

// How long the host has been up, in its two largest units (T047).
export const uptimeText = (bootedAt: string, now: number): string => {
  const minutes = Math.max(0, Math.floor((now - Date.parse(bootedAt)) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes % 60} min`;
  return `${minutes} min`;
};

// The capacity the last boot report gave: CPUs, memory and free disk of the state volume (T047).
export const capacityText = (capacity: {
  readonly cpus: number;
  readonly memoryMb: number;
  readonly diskMb: number;
}): string =>
  `${capacity.cpus} ${capacity.cpus === 1 ? "CPU" : "CPUs"} · ${Math.round(capacity.memoryMb / 1024)} GB memory · ${Math.round(capacity.diskMb / 1024)} GB disk`;
