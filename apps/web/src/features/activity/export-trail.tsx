import { useState } from "react";
import { Button } from "@/components";
import { refusalText } from "@/lib/refusal";
import { toUiError, type UiError } from "@/rpc/errors";

// FR-060: exports the events the Activity screen filters on, through audit.export. The download is made in the browser
// from the events the panel returned; nothing is stored on the panel side. `run` is the procedure call (the screen passes
// the real one; tests pass a fake).
export type ExportFilters = { readonly action?: string; readonly from?: string };
export type ExportRun = (filters: ExportFilters) => Promise<ReadonlyArray<unknown>>;

type Status =
  | { readonly kind: "idle" }
  | { readonly kind: "running" }
  | { readonly kind: "ready"; readonly url: string; readonly count: number }
  | { readonly kind: "failed"; readonly error: UiError };

export function ExportTrail({ run, filters }: { run: ExportRun; filters: ExportFilters }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const start = async () => {
    setStatus({ kind: "running" });
    try {
      const events = await run(filters);
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(events, null, 2)], { type: "application/json" }),
      );
      setStatus({ kind: "ready", url, count: events.length });
    } catch (error) {
      setStatus({ kind: "failed", error: toUiError(error) });
    }
  };
  // In the page header (2I_6s9xt-y): the button, then one short line of state. What the export covers is the tooltip.
  return (
    <div className="flex items-center gap-2">
      {status.kind === "running" && (
        <span role="status" className="text-small text-text-muted">
          Exporting…
        </span>
      )}
      {status.kind === "ready" && (
        <a
          href={status.url}
          download="scalia-activity.json"
          className="text-small text-text underline"
        >
          Ready: {status.count} events. Download
        </a>
      )}
      {status.kind === "failed" && (
        <span role="alert" className="max-w-[420px] text-small text-danger">
          {refusalText(status.error)}
        </span>
      )}
      <Button
        tone="secondary"
        size="sm"
        disabled={status.kind === "running"}
        title="The export takes the action and period filters. Person, resource and result are not part of the export."
        onClick={() => void start()}
      >
        {status.kind === "running" ? "Exporting…" : "Export"}
      </Button>
    </div>
  );
}
