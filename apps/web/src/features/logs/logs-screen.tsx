import { IconFileText } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  Button,
  EmptyState,
  ErrorNotice,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components";
import type { LogEntry } from "@/features/logs/buffer";
import { LiveLines } from "@/features/logs/live-lines";
import { ServiceViewSwitch } from "@/features/logs/service-views";
import { ServiceShell } from "@/features/services/service-shell";
import { routes, serviceParams } from "@/lib/routes";
import type { ServiceScope } from "@/lib/scope";
import { cn } from "@/lib/utils";
import type { Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcQuery } from "@/rpc/query";

const HOUR_MS = 60 * 60 * 1000;
const ALL = "all";
const hourBefore = () => new Date(Date.now() - HOUR_MS).toISOString();

// S09 Logs (heq5DawJqO). On open: the last hour from logs.query, then the live stream from its last line (D-8).
// Filters by release and by replica restart the stream from the same hour. Scalia keeps no older history.
export function LogsScreen({ scope }: { scope: ServiceScope }) {
  const serviceId = scope.service.id;
  const [release, setRelease] = useState<string>(ALL);
  const [replica, setReplica] = useState<string>(ALL);
  const [search, setSearch] = useState("");
  const [seen, setSeen] = useState<{
    releases: ReadonlyArray<number>;
    replicas: ReadonlyArray<string>;
  }>({
    releases: [],
    replicas: [],
  });
  const releaseNumber = release === ALL ? undefined : Number(release);
  const replicaId = replica === ALL ? undefined : replica;
  // Fixed per filter: the window is the hour before the filter was last changed, not a moving one.
  const [since, setSince] = useState(() => hourBefore());
  const pick = (set: (v: string) => void) => (v: string) => {
    set(v);
    setSince(hourBefore());
  };

  const history = useQuery({
    ...rpcQuery(["logs.query", serviceId, releaseNumber, replicaId, since], (panel: Panel) =>
      panel["logs.query"]({
        serviceId,
        since,
        ...(releaseNumber === undefined ? {} : { releaseNumber }),
        ...(replicaId === undefined ? {} : { replicaId }),
      }),
    ),
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const onSeen = (entries: ReadonlyArray<LogEntry>) =>
    setSeen((s) => {
      const releases = new Set(s.releases);
      const replicas = new Set(s.replicas);
      for (const e of entries) {
        releases.add(e.releaseNumber);
        replicas.add(e.replicaId);
      }
      if (releases.size === s.releases.length && replicas.size === s.replicas.length) return s;
      return { releases: [...releases].sort((a, b) => b - a), replicas: [...replicas].sort() };
    });

  return (
    <ServiceShell scope={scope} current="logs" width="wide">
      {() => (
        <div className="flex min-h-0 w-full flex-1 flex-col gap-2.5 pb-[22px]">
          <div className="flex flex-wrap items-center gap-2">
            <ServiceViewSwitch scope={scope} active="logs" />
            <span className="flex-1" />
            <Input
              aria-label="Search lines"
              placeholder="Search lines"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-[30px] w-[240px]"
            />
            <FilterSelect
              label="Release"
              value={release}
              onChange={pick(setRelease)}
              options={[ALL, ...seen.releases.map(String)]}
              render={(v) => (v === ALL ? "All releases" : `Release ${v}`)}
            />
            <FilterSelect
              label="Replica"
              value={replica}
              onChange={pick(setReplica)}
              options={[ALL, ...seen.replicas]}
              render={(v) => (v === ALL ? "All replicas" : `Replica ${v.slice(-2)}`)}
            />
          </div>
          {history.isPending && (
            <p className="py-10 text-center text-body text-text-muted">
              Loading the last hour of lines…
            </p>
          )}
          {history.isError && <LogsError error={history.error} scope={scope} />}
          {history.isSuccess && (
            <LiveLines
              key={`${releaseNumber ?? ""}|${replicaId ?? ""}|${since}`}
              serviceId={serviceId}
              releaseNumber={releaseNumber}
              replicaId={replicaId}
              history={history.data}
              // With no line in the history the tail starts at the window's start, which is fixed for this filter. A
              // fallback made at render time changed on every render and reopened the tail each time.
              since={history.data.at(-1)?.at ?? since}
              search={search}
              onSeen={onSeen}
              empty={<NoLogLines scope={scope} />}
            />
          )}
          <p className={cn("text-small text-text-dim")}>
            Live, plus the last hour when the screen opens. Scalia keeps no log history beyond that.
            Above 1,000 lines per second the oldest lines are dropped.
          </p>
        </div>
      )}
    </ServiceShell>
  );
}

export function LogsError({ error, scope }: { error: unknown; scope: ServiceScope }) {
  const ui = toUiError(error);
  if (ui.tag === "NotFound") {
    return (
      <EmptyState
        icon={<IconFileText size={20} stroke={1.8} />}
        title="Not found"
        hint={`${scope.service.name} is not in a project you can see. Ask a member of the project for access.`}
        action={
          <Button asChild tone="secondary" size="sm">
            <Link {...routes.projects}>Back to projects</Link>
          </Button>
        }
      />
    );
  }
  return <ErrorNotice error={ui} />;
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  render,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: ReadonlyArray<string>;
  render: (v: string) => string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label}>
        <SelectValue>{render(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o} value={o}>
            {render(o)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// S09: a service with no line in the last hour (ADR-034: no log history, so only live lines show).
export function NoLogLines({ scope }: { scope: ServiceScope }) {
  return (
    <EmptyState
      icon={<IconFileText size={20} stroke={1.8} />}
      title="No log lines"
      hint="The service has written no line in the last hour, so it may be stopped. Scalia keeps no log history, so lines show here only while the service writes them."
      action={
        <Button asChild tone="secondary" size="sm">
          <Link {...routes.service(serviceParams(scope))}>Open the service</Link>
        </Button>
      }
    />
  );
}
