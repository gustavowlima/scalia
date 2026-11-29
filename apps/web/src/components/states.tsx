import { IconCheck, IconCopy } from "@tabler/icons-react";
import type * as React from "react";
import { cloneElement, useState } from "react";
import { Callout, CodeBlock, Status } from "@/components/feedback";
import { Button } from "@/components/ui/button";
import type { UiError } from "@/rpc/errors";

// FR-010: the cause and the fix the panel sent, never a stack trace.
export function ErrorNotice({ error }: { error: UiError }) {
  return (
    <Callout tone="danger">
      {error.cause} {error.fix}
    </Callout>
  );
}

// FR-012: written but not converged yet. Never says "done" until the panel reports it.
export function Converging({ children = "Converging" }: { children?: React.ReactNode }) {
  return <Status tone="primary">{children}</Status>;
}

// FR-016 (D-6): the action stays visible but disabled, with the role it needs, so people know whom to ask.
export function RoleAction({
  allowed,
  need,
  children,
}: {
  allowed: boolean;
  need: string;
  children: React.ReactElement<{ disabled?: boolean }>;
}) {
  if (allowed) return children;
  return (
    <span className="inline-flex items-center gap-2">
      {cloneElement(children, { disabled: true })}
      <span className="text-small text-text-dim">Needs {need}</span>
    </span>
  );
}

// FR-017: a token is shown once. It lives only in this component's state and is gone when it unmounts.
export function OneTimeSecret({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <CodeBlock>{value}</CodeBlock>
      <div className="flex items-center justify-between gap-3">
        <span className="text-small text-warning">Copy it now. It will not be shown again.</span>
        <Button
          size="xs"
          onClick={() => {
            void navigator.clipboard?.writeText(value);
            setCopied(true);
          }}
        >
          {copied ? <IconCheck /> : <IconCopy />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

export type Phase = { readonly name: string; readonly label: string };

// FR-013: the phases of a long operation, in order; the current one is in progress, a failure is named.
export function OperationPhases({
  phases,
  current,
  failed = false,
}: {
  phases: ReadonlyArray<Phase>;
  current: string;
  failed?: boolean;
}) {
  const at = phases.findIndex((p) => p.name === current);
  return (
    <ol className="flex flex-col gap-2" aria-label="Operation phases">
      {phases.map((phase, i) => {
        const state = i < at ? "done" : i === at ? (failed ? "failed" : "active") : "pending";
        return (
          <li key={phase.name} data-state={state} aria-current={i === at ? "step" : undefined}>
            <Status
              tone={
                state === "done"
                  ? "success"
                  : state === "active"
                    ? "primary"
                    : state === "failed"
                      ? "danger"
                      : "muted"
              }
            >
              {phase.label}
            </Status>
          </li>
        );
      })}
    </ol>
  );
}
