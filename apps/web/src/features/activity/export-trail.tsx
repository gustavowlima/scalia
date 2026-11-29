import { useState } from "react";
import { Button, ErrorNotice } from "@/components";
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
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        tone="secondary"
        size="sm"
        disabled={status.kind === "running"}
        onClick={() => void start()}
      >
        {status.kind === "running" ? "Exporting…" : "Export"}
      </Button>
      {status.kind === "running" && (
        <span role="status" className="text-small text-text-muted">
          Exporting. The file is ready when this says so.
        </span>
      )}
      {status.kind === "ready" && (
        <a
          href={status.url}
          download="scalia-activity.json"
          className="text-small text-primary underline"
        >
          Ready: {status.count} events. Download the JSON file.
        </a>
      )}
      {status.kind === "failed" && <ErrorNotice error={status.error} />}
      <span className="text-small text-text-dim">
        The export takes the action and period filters. Person, resource and result are not part of
        the export.
      </span>
    </div>
  );
}
