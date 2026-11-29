import { defineAuditAction } from "evlog";
import type { PanelAuditAction } from "@/audit/actions";
import { recordDenial } from "@/audit/record";

// Browser requests to /rpc (D-7, FR-004, FR-005). A request with an Origin header comes from a browser: it must come
// from the panel's own origin and, for HTTP, carry the anti-CSRF header. A request without Origin (the CLI) is not affected.
export const CSRF_HEADER = "x-scalia-csrf";

// Stored in the audit trail: renaming it is a breaking change for readers of the trail.
const rpcBrowserRequest = defineAuditAction("rpc.browserRequest") as unknown as PanelAuditAction;

export type GuardRefusal = { readonly cause: string; readonly fix: string };

export const checkBrowserRequest = (
  headers: Readonly<Record<string, string | undefined>>,
  panelOrigin: string | undefined,
  options: { readonly requireCsrfHeader: boolean },
): GuardRefusal | null => {
  const origin = headers.origin;
  if (origin === undefined) return null;
  let refusal: GuardRefusal | null = null;
  if (panelOrigin === undefined || origin !== panelOrigin) {
    refusal = {
      cause: `requests from origin "${origin}" are not accepted; only the panel's own origin is`,
      fix: "Open the panel from its own address; other sites cannot call the panel API",
    };
  } else if (options.requireCsrfHeader && headers[CSRF_HEADER] !== "1") {
    refusal = {
      cause: `the request has no ${CSRF_HEADER} header`,
      fix: `Send '${CSRF_HEADER}: 1' with every panel API request from the browser`,
    };
  }
  if (refusal !== null) {
    recordDenial(
      rpcBrowserRequest,
      { actor: { type: "user", id: "anonymous" }, target: { type: "rpc", id: "browser" } },
      refusal.cause,
    );
  }
  return refusal;
};

// The panel origin (scheme, host, port) from its public URL, e.g. https://panel.example.com/ -> https://panel.example.com.
export const originOf = (publicUrl: string | undefined): string | undefined =>
  publicUrl === undefined ? undefined : new URL(publicUrl).origin;
