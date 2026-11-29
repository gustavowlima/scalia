// The one client for the panel's browser HTTP endpoints: Better Auth under /api/auth (ADR-036) and the /health probe.
// Every call goes out the same way (same origin, the session cookie, JSON), and the answer is parsed once in `send`.
// A non-2xx answer or an unreachable panel becomes a Refusal (cause and fix) in that one place, through the
// refuse policy each endpoint names below. Tokens never reach this module: the server sets the session cookie (FR-003),
// and no password or code is logged (FR-007).
import { DeviceVerification } from "@scalia/contracts";
import { Option, Predicate, Schema } from "effect";

export type Refusal = { readonly cause: string; readonly fix: string };
export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: Refusal };

// Better Auth's session answer, decoded once in `fetchSession`. Extra fields on the wire (the token, the expiry) are
// dropped by the decoder, so no token reaches the browser. The optional fields are nullable on the wire (a user with
// no second factor, a row with no active organization); the readers check them with typeof or `!== true`.
const SessionAnswer = Schema.Struct({
  user: Schema.Struct({
    id: Schema.String,
    name: Schema.optionalKey(Schema.NullOr(Schema.String)),
    email: Schema.optionalKey(Schema.NullOr(Schema.String)),
    twoFactorEnabled: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  }),
  // Better Auth's organization plugin keeps the active organization on the session row (single org in the MVP).
  session: Schema.optionalKey(
    Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      activeOrganizationId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});
export type Session = typeof SessionAnswer.Type;

// The authenticator setup: the URI carries the secret (shown once), and the backup codes come back once.
export type TotpSetup = { readonly totpURI: string; readonly backupCodes: ReadonlyArray<string> };

// One of the person's sessions: its id names it, and no token reaches the browser (FR-003).
export type SessionRow = {
  readonly id: string;
  readonly userAgent: string | undefined;
  readonly createdAt: string;
};

const UNREACHABLE: Refusal = {
  cause: "The panel could not be reached.",
  fix: "Check your connection; your apps keep running. Try again in a moment.",
};

const SESSION_UNREADABLE: Refusal = {
  cause: "Your session could not be read.",
  fix: "Try again in a moment.",
};

const SIGN_IN_REFUSED: Refusal = {
  cause: "The email or password did not match.",
  fix: "Check both and try again.",
};

const TOTP_REFUSED: Refusal = {
  cause: "This code was not accepted. It may have expired.",
  fix: "Codes change every 30 seconds. Wait for the next one in your authenticator app and try again.",
};

const BACKUP_CODE_REFUSED: Refusal = {
  cause: "This recovery code was not accepted.",
  fix: "Check it and try again. Each recovery code works once.",
};

// Account writes answer a status; the screen says what to do about it, never the raw body (FR-010).
const accountRefusal = (status: number): Refusal => {
  if (status === 401) return { cause: "Your session has ended.", fix: "Sign in again." };
  if (status === 400 || status === 403) {
    return {
      cause: "The panel did not accept this. The password or the code may be wrong.",
      fix: "Check what you typed and try again.",
    };
  }
  return { cause: "The change did not go through.", fix: "Try again in a moment." };
};

const GET_HELP =
  "Run scalia login in your terminal to get a new code, then open the link it shows.";

// The device flow's error codes (better-auth device-authorization, error-codes) in plain words. Anything else is a
// generic failure, never a raw message.
export const deviceRefusal = (code: string | undefined): Refusal => {
  switch (code) {
    case "EXPIRED_USER_CODE":
    case "EXPIRED_DEVICE_CODE":
      return { cause: "This sign-in code has expired.", fix: GET_HELP };
    case "INVALID_USER_CODE":
    case "INVALID_DEVICE_CODE":
      return {
        cause: "This code is not one Scalia issued.",
        fix: `Check the code in your terminal. ${GET_HELP}`,
      };
    case "DEVICE_CODE_ALREADY_PROCESSED":
      return { cause: "This code was already approved or denied.", fix: GET_HELP };
    default:
      return {
        cause: "The panel could not check this code.",
        fix: `Try again in a moment. ${GET_HELP}`,
      };
  }
};

// The error code a failed device call carries in its body, when it has one.
const errorCodeOf = (data: unknown): string | undefined =>
  Predicate.isObject(data) && "code" in data && typeof data.code === "string"
    ? data.code
    : undefined;

// The one place a request goes out and its answer comes back. `read` takes the 2xx body and returns the value, or
// undefined when the body is not the shape the endpoint promises (that counts as a refusal, with status 500).
// `refuse` maps a non-2xx answer to the refusal the person sees.
const send = async <T>(
  method: "GET" | "POST",
  path: string,
  options: {
    readonly body?: Record<string, unknown>;
    readonly read: (data: unknown) => T | undefined;
    readonly refuse: (status: number, data: unknown) => Refusal;
  },
): Promise<Outcome<T>> => {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
  } catch {
    return { ok: false, refusal: UNREACHABLE };
  }
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, refusal: options.refuse(res.status, data) };
  const value = options.read(data);
  return value === undefined
    ? { ok: false, refusal: options.refuse(500, data) }
    : { ok: true, value };
};

const isTwoFactorRedirect = (data: unknown): boolean =>
  Predicate.isObject(data) && "twoFactorRedirect" in data && data.twoFactorRedirect === true;

const nothing = (): null => null;

// GET /api/auth/get-session: the signed-in person, or null when no session is open.
export const fetchSession = () =>
  send<Session | null>("GET", "/api/auth/get-session", {
    // A body that does not decode as a session is an unexpected answer: it counts as unreadable (refuse with 500).
    read: (data) =>
      data === null ? null : Option.getOrUndefined(Schema.decodeUnknownOption(SessionAnswer)(data)),
    refuse: () => SESSION_UNREADABLE,
  });

// POST /api/auth/sign-in/email. `twoFactor` is the server's answer that the password was right and the second factor
// is pending; the session cookie is set only when it is false.
export const signIn = (email: string, password: string) =>
  send<{ readonly twoFactor: boolean }>("POST", "/api/auth/sign-in/email", {
    body: { email, password },
    read: (data) => ({ twoFactor: isTwoFactorRedirect(data) }),
    refuse: () => SIGN_IN_REFUSED,
  });

export const verifyTotpCode = (code: string) =>
  send<null>("POST", "/api/auth/two-factor/verify-totp", {
    body: { code },
    read: nothing,
    refuse: () => TOTP_REFUSED,
  });

export const verifyBackupCode = (code: string) =>
  send<null>("POST", "/api/auth/two-factor/verify-backup-code", {
    body: { code },
    read: nothing,
    refuse: () => BACKUP_CODE_REFUSED,
  });

// GET /api/auth/device?user_code=… : checks the code and claims it for this session. The request details come only
// when the signed-in person owns the code; the answer is still a success without them.
export const deviceStatus = (userCode: string) =>
  send<{ readonly request: DeviceVerification | undefined }>(
    "GET",
    `/api/auth/device?user_code=${encodeURIComponent(userCode)}`,
    {
      read: (data) => ({
        request: Option.getOrUndefined(Schema.decodeUnknownOption(DeviceVerification)(data)),
      }),
      refuse: (_status, data) => deviceRefusal(errorCodeOf(data)),
    },
  );

// POST /api/auth/device/approve | deny with { userCode }.
export const deviceDecision = (userCode: string, decision: "approve" | "deny") =>
  send<null>("POST", `/api/auth/device/${decision}`, {
    body: { userCode },
    read: nothing,
    refuse: (_status, data) => deviceRefusal(errorCodeOf(data)),
  });

// POST /api/auth/two-factor/enable. The secret and the backup codes come back once.
export const enableTotp = (password: string) =>
  send<TotpSetup>("POST", "/api/auth/two-factor/enable", {
    body: { password },
    read: (data) => {
      if (!Predicate.isObject(data)) return undefined;
      const { totpURI, backupCodes } = data;
      if (typeof totpURI !== "string" || !Array.isArray(backupCodes)) return undefined;
      return {
        totpURI,
        backupCodes: backupCodes.filter((c): c is string => typeof c === "string"),
      };
    },
    refuse: accountRefusal,
  });

export const disableTotp = (password: string) =>
  send<null>("POST", "/api/auth/two-factor/disable", {
    body: { password },
    read: nothing,
    refuse: accountRefusal,
  });

export const generateBackupCodes = (password: string) =>
  send<ReadonlyArray<string>>("POST", "/api/auth/two-factor/generate-backup-codes", {
    body: { password },
    read: (data) => {
      if (!Predicate.isObject(data) || !Array.isArray(data.backupCodes)) return undefined;
      return data.backupCodes.filter((c): c is string => typeof c === "string");
    },
    refuse: accountRefusal,
  });

// GET /api/auth/list-sessions. Rows without an id are skipped: the id is what the screen acts on.
export const listSessions = () =>
  send<ReadonlyArray<SessionRow>>("GET", "/api/auth/list-sessions", {
    read: (data) => {
      if (!Array.isArray(data)) return undefined;
      return data.flatMap((s): SessionRow[] => {
        if (!Predicate.isObject(s) || typeof s.id !== "string") return [];
        return [
          {
            id: s.id,
            userAgent: typeof s.userAgent === "string" ? s.userAgent : undefined,
            createdAt: typeof s.createdAt === "string" ? s.createdAt : "",
          },
        ];
      });
    },
    refuse: accountRefusal,
  });

// POST /api/auth/session-guard/revoke-by-id: ends one of the person's own sessions by its id (server:
// auth/session-guard.ts). The panel answers 2xx; the body is not needed.
export const revokeSession = (sessionId: string) =>
  send<null>("POST", "/api/auth/session-guard/revoke-by-id", {
    body: { sessionId },
    read: nothing,
    refuse: accountRefusal,
  });

export const revokeOtherSessions = () =>
  send<null>("POST", "/api/auth/revoke-other-sessions", {
    body: {},
    read: nothing,
    refuse: accountRefusal,
  });

// GET /health, the panel's own probe. Reachable and 2xx is ok; anything else is not.
export const checkHealth = async (): Promise<boolean> => {
  const reply = await send<null>("GET", "/health", { read: nothing, refuse: () => UNREACHABLE });
  return reply.ok;
};
