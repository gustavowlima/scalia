import { IconLink, IconLock, IconLockOpen } from "@tabler/icons-react";
import type * as React from "react";
import { Status, type StatusTone } from "@/components/feedback";
import { cn } from "@/lib/utils";

// Discreet title of a group above a RowGroup or Card, with an optional action at the end.
export function GroupLabel({
  children,
  end,
}: {
  children: React.ReactNode;
  end?: React.ReactNode;
}) {
  return (
    <div className="mt-2 flex min-h-6 items-center justify-between px-1 text-[13px] text-text-muted">
      <span>{children}</span>
      {end}
    </div>
  );
}

// A card without inner padding that stacks rows with a hairline between them. Every list in a column uses it.
export function RowGroup({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-card border border-border bg-card [&>*+*]:border-t [&>*+*]:border-border",
        className,
      )}
    >
      {children}
    </div>
  );
}

// A row: lead (avatar or icon), title with optional description, trailing content (chip, status, action).
export function ListRow({
  title,
  desc,
  lead,
  trailing,
  selected = false,
  className,
}: {
  title: React.ReactNode;
  desc?: React.ReactNode;
  lead?: React.ReactNode;
  trailing?: React.ReactNode;
  selected?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-14 items-center gap-3 px-4 py-2.5 hover:bg-fill-faint",
        selected && "bg-primary-faint",
        className,
      )}
    >
      {lead && <span className="flex shrink-0">{lead}</span>}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-body font-medium text-text">{title}</span>
        {desc && <span className="truncate text-small text-text-muted">{desc}</span>}
      </div>
      {trailing && (
        <div className="flex items-center gap-2 text-small text-text-muted">{trailing}</div>
      )}
    </div>
  );
}

// One fact inside a RowGroup: discreet label left, value right.
export function KeyValue({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2.5 text-body">
      <span className="text-text-muted">{label}</span>
      <span className="text-right text-text">{children}</span>
    </div>
  );
}

// Neutral initials disc for a person or service; colour never carries meaning here.
export function Avatar({ initials, size = 32 }: { initials: string; size?: number }) {
  return (
    <span
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-full border border-border bg-fill-faint text-[11px] font-semibold text-text-muted"
    >
      {initials}
    </span>
  );
}

export type ProjectState = "healthy" | "deploying" | "degraded" | "idle";

const projectStatus: Record<ProjectState, { tone: StatusTone; label: string }> = {
  healthy: { tone: "success", label: "Healthy" },
  deploying: { tone: "primary", label: "Deploying" },
  degraded: { tone: "danger", label: "Failing" },
  idle: { tone: "muted", label: "Nothing running" },
};

// A project in a list: identity, environments, services summary and its state as dot + word. No role shown.
export function ProjectRow({
  initials,
  name,
  envs,
  summary,
  state,
  issue,
}: {
  initials: string;
  name: string;
  envs: string;
  summary: string;
  state: ProjectState;
  issue?: string;
}) {
  const s = projectStatus[state];
  return (
    <div className="flex items-center gap-3.5 px-4 py-3.5 hover:bg-fill-faint">
      <Avatar initials={initials} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-baseline gap-2.5">
          <span className="text-body font-semibold">{name}</span>
          <span className="text-small text-text-dim">{envs}</span>
        </div>
        <span className="truncate text-small text-text-muted">{summary}</span>
      </div>
      <Status tone={s.tone}>{issue ?? s.label}</Status>
    </div>
  );
}

const varIcon = { plain: IconLockOpen, secret: IconLock, linked: IconLink } as const;

// An environment variable: kind icon (plain, secret with lock, linked from another service), mono name, value.
export function VarRow({
  kind,
  name,
  value,
  action,
}: {
  kind: keyof typeof varIcon;
  name: string;
  value: string;
  action?: React.ReactNode;
}) {
  const Icon = varIcon[kind];
  return (
    <div className="flex min-h-12 items-center gap-3 px-4 py-2">
      <span
        title={kind}
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-lg bg-fill-faint text-text-muted",
          kind === "linked" && "bg-primary-faint text-primary-text",
        )}
      >
        <Icon size={15} stroke={1.8} />
      </span>
      <span className="w-[200px] shrink-0 truncate font-mono text-small text-text">{name}</span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-small",
          kind === "linked" ? "text-primary-text" : "text-text-2",
        )}
      >
        {kind === "secret" ? "••••••••" : value}
      </span>
      {action}
    </div>
  );
}
