import { Predicate } from "effect";
import { HttpClientError } from "effect/http";
import { RpcClientError } from "effect/rpc";

// What a screen shows for a failure: the cause and the fix the panel sent, never a stack trace (FR-010).
// `field` names the form field a ValidationError points at (FR-011).
export type UiError = {
  readonly tag: string;
  readonly cause: string;
  readonly fix: string;
  readonly field?: string;
};

export type CauseAndFix = Pick<UiError, "cause" | "fix">;

// The answer for an error that carries no cause and fix of its own (a crash, a stray value).
export const UNEXPECTED_FAILURE: CauseAndFix = {
  cause: "Something went wrong in the panel.",
  fix: "Try again. If it keeps happening, check Activity for details.",
};

// Two failures that look alike from a screen but need different fixes. TRANSPORT: no answer came back, so the network
// or the panel is down. PROTOCOL: an answer came back and the app could not read it, so the app and the panel are on
// different versions (or the panel is broken); a retry alone will not change that.
const TRANSPORT: CauseAndFix = {
  cause: "The panel could not be reached.",
  fix: "Check your connection; your apps keep running. Try again in a moment.",
};
const PROTOCOL: CauseAndFix = {
  cause: "The panel answered with something the app could not read.",
  fix: "Check that the app and the panel run the same version, then reload the page.",
};

const tagOf = (error: unknown): string | undefined =>
  Predicate.isObject(error) && "_tag" in error && typeof error._tag === "string"
    ? error._tag
    : undefined;

// The cause and fix an error carries (a Refusal, or a UiError), or undefined when it carries neither as strings.
export const refusalOf = (error: unknown): CauseAndFix | undefined => {
  if (!Predicate.isObject(error) || !("cause" in error) || !("fix" in error)) return undefined;
  const { cause, fix } = error;
  return typeof cause === "string" && typeof fix === "string" ? { cause, fix } : undefined;
};

export const isDuplicate = (error: unknown): boolean => tagOf(error) === "DuplicateRequest";

export const toUiError = (error: unknown): UiError => {
  const tag = tagOf(error) ?? "Unknown";
  const refusal = refusalOf(error);
  if (refusal !== undefined) {
    const field =
      Predicate.isObject(error) && "field" in error && typeof error.field === "string"
        ? error.field
        : undefined;
    return field === undefined ? { tag, ...refusal } : { tag, ...refusal, field };
  }
  if (error instanceof RpcClientError.RpcClientError) {
    const { reason } = error;
    switch (reason._tag) {
      case "HttpError": {
        // `kind` says what happened: no response came back, the panel answered with a status, or the answer
        // could not be read.
        if (reason.kind === "TransportError") return { tag: "Offline", ...TRANSPORT };
        if (
          reason.kind === "StatusCodeError" &&
          reason.cause instanceof HttpClientError.StatusCodeError
        ) {
          const { status } = reason.cause.response;
          if (status === 401) {
            return {
              tag: "Unauthenticated",
              cause: "Your session has ended.",
              fix: "Sign in again.",
            };
          }
          // A 403 from the panel's HTTP edge is the browser guard (origin or anti-CSRF header), never a role check: a role
          // denial is a typed Forbidden inside the RPC answer (see refusalOf). The guard's body is not shown: its cause
          // echoes the request's Origin header, which is not a fixed string.
          if (status === 403) {
            return {
              tag: "BrowserGuard",
              cause: "The request was refused by the browser guard.",
              fix: "Reload the page; if this keeps happening, sign in again.",
            };
          }
          return {
            tag: "HttpError",
            cause: `The panel answered HTTP ${status}.`,
            fix: "Try again in a moment. Your apps keep running.",
          };
        }
        if (reason.kind === "DecodeError" || reason.kind === "EmptyBodyError") {
          return { tag: "ProtocolError", ...PROTOCOL };
        }
        return { tag, ...UNEXPECTED_FAILURE };
      }
      // A socket that never opened, or dropped, means no answer reached the app.
      case "SocketOpenError":
      case "SocketUpgradeError":
      case "SocketReadError":
      case "SocketWriteError":
      case "SocketCloseError":
        return { tag: "Offline", ...TRANSPORT };
      // A message the app could not decode, or a protocol violation: the panel answered, in a shape the app does not know.
      case "RpcClientDefect":
        return { tag: "ProtocolError", ...PROTOCOL };
      default:
        return { tag, ...UNEXPECTED_FAILURE };
    }
  }
  return { tag, ...UNEXPECTED_FAILURE };
};
