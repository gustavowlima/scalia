import { IconChevronDown } from "@tabler/icons-react";
import type * as React from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

export type StatusTone = "muted" | "primary" | "success" | "warning" | "danger";

const statusText: Record<StatusTone, string> = {
  muted: "text-text-muted before:bg-text-dim",
  primary: "text-primary-text before:bg-primary",
  success: "text-success before:bg-success",
  warning: "text-warning before:bg-warning",
  danger: "text-danger before:bg-danger",
};

// A dot with a word for a state. Never colour alone. The word takes the tone's colour, as the Doop Status component
// (c72zqnhyck) draws it; muted stays grey.
export function Status({
  tone = "muted",
  children,
}: {
  tone?: StatusTone;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap text-small before:size-1.5 before:rounded-full before:content-['']",
        statusText[tone],
      )}
    >
      {children}
    </span>
  );
}

// A summary number on top of a list. Only danger colours the value.
export function StatTile({
  label,
  value,
  hint,
  tone = "neutral",
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "neutral" | "danger";
}) {
  return (
    <div className="flex flex-col gap-0.5 rounded-card border border-border bg-card px-4 py-3.5">
      <span className="text-small text-text-muted">{label}</span>
      <span
        className={cn(
          "text-[22px] leading-tight font-semibold tabular-nums",
          tone === "danger" ? "text-danger" : "text-text",
        )}
      >
        {value}
      </span>
      {hint && <span className="text-[12px] text-text-dim">{hint}</span>}
    </div>
  );
}

// How much of a limit is used, with label and value above the bar.
export function Meter({
  label,
  value,
  percent,
}: {
  label: string;
  value: string;
  percent: number;
}) {
  return (
    <div className="w-full">
      <div className="mb-2 flex justify-between text-[13px] text-text-2 tabular-nums">
        <span>{label}</span>
        <span>{value}</span>
      </div>
      <Progress value={percent} aria-label={label} />
    </div>
  );
}

const calloutTone = {
  info: "bg-primary-soft before:bg-primary",
  warning: "bg-warning-soft before:bg-warning",
  danger: "bg-danger-soft before:bg-danger",
} as const;

// A notice tied to what it is about: what happened and what to do. In the flow, full column width.
export function Callout({
  tone = "info",
  children,
  action,
}: {
  tone?: keyof typeof calloutTone;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex w-full items-start gap-3 rounded-[14px] px-4 py-3 text-body text-text-2 before:mt-[7px] before:size-1.5 before:shrink-0 before:rounded-full before:content-['']",
        calloutTone[tone],
      )}
    >
      <span className="flex-1">{children}</span>
      {action}
    </div>
  );
}

// What shows when there is nothing yet: icon tile, title, one sentence, and the next action (FR-015).
export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  hint: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <span className="mb-2 flex size-12 items-center justify-center rounded-[14px] bg-fill-faint text-text-muted">
        {icon}
      </span>
      <span className="text-title font-semibold">{title}</span>
      <span className="max-w-[360px] text-body text-text-muted">{hint}</span>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

// Commands and code in mono on the code ground; long values wrap.
export function CodeBlock({ children }: { children: string }) {
  return (
    <pre className="w-full rounded-field bg-code px-4 py-3 font-mono text-small break-all whitespace-pre-wrap text-text-2">
      {children}
    </pre>
  );
}

// A setting: bold name, one sentence on its effect, the control below (or beside with layout "side").
export function SettingRow({
  title,
  hint,
  layout = "stacked",
  children,
}: {
  title: string;
  hint?: string;
  layout?: "stacked" | "side";
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex gap-2.5",
        layout === "side" ? "items-center justify-between" : "flex-col",
      )}
    >
      <div className="flex flex-col gap-0.5">
        <span className="text-body font-semibold text-text">{title}</span>
        {hint && <span className="text-[13px] text-text-muted">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

// Hides rare settings: a title, a short list of what is inside, and the chevron. Closed by default.
export function Disclosure({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <Collapsible className="rounded-[14px] bg-fill-faint">
      <CollapsibleTrigger className="group flex w-full cursor-default items-center gap-2.5 px-3.5 py-3 text-left">
        <span className="text-body font-semibold">{title}</span>
        <span className="flex-1 truncate text-small text-text-muted">{hint}</span>
        <IconChevronDown
          size={16}
          className="text-text-muted transition-transform group-data-[state=open]:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-4 px-3.5 pb-3.5">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

// A labelled field: label above (bound to the control by id), control, optional hint below; an error turns the
// hint red (FR-011).
export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-small font-medium text-text-2">
        {label}
      </label>
      {children}
      {(error ?? hint) && (
        <span
          className={cn("text-[12px] leading-[17px]", error ? "text-danger" : "text-text-muted")}
        >
          {error ?? hint}
        </span>
      )}
    </div>
  );
}

// A vertical card to pick where something comes from (image, GitHub…); chosen = primary edge.
export function SourceTile({
  icon,
  title,
  hint,
  chosen = false,
  onSelect,
}: {
  icon: React.ReactNode;
  title: string;
  hint: string;
  chosen?: boolean;
  onSelect?: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onSelect}
      className={cn(
        "flex cursor-default flex-col items-start gap-2 rounded-card bg-card p-4 text-left shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-fill-faint",
        chosen && "bg-primary-faint shadow-[inset_0_0_0_1px_var(--color-primary)]",
      )}
    >
      <span
        className={cn(
          "flex size-9 items-center justify-center rounded-[10px] bg-raised",
          chosen && "bg-primary-soft text-primary-text",
        )}
      >
        {icon}
      </span>
      <span className="text-body font-semibold">{title}</span>
      <span className="text-small text-text-muted">{hint}</span>
    </button>
  );
}
