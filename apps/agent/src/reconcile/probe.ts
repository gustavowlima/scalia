// One HTTP GET against a replica, reduced to a health sample for healthStatus (T041).
// Refusals (bad target, bad timeout) come back as Result errors, never as samples. Connection errors and
// timeouts are samples with ok false. Never follows redirects, never probes outside the replica range,
// never logs response bodies. The clock is injected so tests control `at`.

import type { Refusal, Result } from "@/reconcile/types";

export type ProbeTarget = { readonly ip: string; readonly port: number; readonly path: string };

export type ProbeFailure = "timeout" | "connection" | "status";

// status is null when no response arrived (timeout or connection error).
export type ProbeSample = {
  readonly at: number;
  readonly ok: boolean;
  readonly status: number | null;
  readonly reason?: ProbeFailure;
};

export type ProbeRefusal = Refusal<"target" | "timeout">;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type ProbeOptions = {
  readonly now: () => number;
  readonly timeoutMs?: number;
  readonly fetch?: FetchLike;
};

// Replica range from apps/api/src/network/ipam.ts (ADR-023): 10.96.0.0/12, i.e. 10.96.0.0 to 10.111.255.255.
// Duplicated because agent code must not import from apps/api.
const REPLICA_FIRST = 10 * 2 ** 24 + 96 * 2 ** 16;
const REPLICA_LAST = 10 * 2 ** 24 + 111 * 2 ** 16 + 0xffff;

const DEFAULT_TIMEOUT_MS = 2000;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 30000;

const IPV4 = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;

// Returns the address as an integer, or undefined when the text is not a plain dotted IPv4 address.
const parseIpv4 = (ip: string): number | undefined => {
  const match = IPV4.exec(ip);
  if (!match) return undefined;
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) return undefined;
  return octets.reduce((acc, octet) => acc * 256 + octet, 0);
};

const checkTarget = (target: ProbeTarget): ProbeRefusal | undefined => {
  const address = parseIpv4(target.ip);
  if (address === undefined || address < REPLICA_FIRST || address > REPLICA_LAST)
    return {
      kind: "target",
      cause: `${target.ip} is not inside the replica range 10.96.0.0/12`,
      fix: "Probe only the replica IP assigned by the IPAM, a dotted IPv4 address from 10.96.0.0 to 10.111.255.255",
    };
  if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535)
    return {
      kind: "target",
      cause: `port ${target.port} is not in 1..65535`,
      fix: "Pass the port the replica listens on",
    };
  if (!target.path.startsWith("/"))
    return {
      kind: "target",
      cause: `path "${target.path}" does not start with "/"`,
      fix: "Pass an absolute request path such as /health",
    };
  return undefined;
};

const checkTimeout = (timeoutMs: number): ProbeRefusal | undefined =>
  Number.isFinite(timeoutMs) && timeoutMs >= MIN_TIMEOUT_MS && timeoutMs <= MAX_TIMEOUT_MS
    ? undefined
    : {
        kind: "timeout",
        cause: `timeoutMs ${timeoutMs} is outside ${MIN_TIMEOUT_MS}..${MAX_TIMEOUT_MS}`,
        fix: `Pass a timeout between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} milliseconds`,
      };

// AbortSignal.timeout rejects with TimeoutError; an explicit abort rejects with AbortError.
const isTimeoutError = (error: unknown): boolean => {
  const name =
    typeof error === "object" && error !== null && "name" in error ? error.name : undefined;
  return name === "TimeoutError" || name === "AbortError";
};

export const probeHttp = async (
  target: ProbeTarget,
  options: ProbeOptions,
): Promise<Result<ProbeSample, ProbeRefusal>> => {
  const targetRefusal = checkTarget(target);
  if (targetRefusal) return { ok: false, error: targetRefusal };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutRefusal = checkTimeout(timeoutMs);
  if (timeoutRefusal) return { ok: false, error: timeoutRefusal };

  const fetchImpl = options.fetch ?? globalThis.fetch;
  const at = options.now();
  const url = `http://${target.ip}:${target.port}${target.path}`;
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The status already decided the sample. A failed cancel only means the socket is not reused.
    await response.body?.cancel().catch(() => undefined);
    const status = response.status;
    if (status >= 200 && status < 300) return { ok: true, value: { at, ok: true, status } };
    return { ok: true, value: { at, ok: false, status, reason: "status" } };
  } catch (error) {
    const reason: ProbeFailure = isTimeoutError(error) ? "timeout" : "connection";
    return { ok: true, value: { at, ok: false, status: null, reason } };
  }
};
