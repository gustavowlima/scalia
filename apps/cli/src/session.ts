// The CLI's session with a panel (T047, T052, T035): `scalia login` runs Better Auth's device flow. The panel shows the code
// on /device, a signed-in person approves it there (2FA is part of that sign-in), and the CLI receives a session token it uses
// as its bearer. The organization is the session's active one (a person in one organization), or the one passed with --org.
import { Duration, Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { PlatError } from "@/client";

// The client id the panel's device flow records for the CLI.
export const CLI_CLIENT_ID = "scalia-cli";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

const DeviceCode = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  verification_uri_complete: Schema.optionalKey(Schema.String),
  interval: Schema.optionalKey(Schema.Number),
  expires_in: Schema.Number,
});
const TokenAnswer = Schema.Union([
  Schema.Struct({ access_token: Schema.String }),
  Schema.Struct({ error: Schema.String, error_description: Schema.optionalKey(Schema.String) }),
]);
export const SessionAnswer = Schema.Struct({
  user: Schema.Struct({
    email: Schema.String,
    name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  session: Schema.Struct({
    activeOrganizationId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});
export type SessionAnswer = typeof SessionAnswer.Type;

const failure = (message: string, cause: string, fix: string) =>
  new PlatError({ message, cause, fix });

const unreachable = (panelUrl: string, error: unknown) =>
  failure(
    `the panel at ${panelUrl} did not answer`,
    error instanceof Error ? error.message : String(error),
    "Check the panel URL (https://…) and that this machine can reach it, then run scalia login again.",
  );

const postJson = (url: string, body: Record<string, string>) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
    );
    return yield* response.json;
  });

// The URL a person opens: the complete one when the panel gives it, else the page plus the code to type.
const verificationOf = (panelUrl: string, code: typeof DeviceCode.Type) => {
  const absolute = (path: string) => (path.startsWith("http") ? path : `${panelUrl}${path}`);
  return code.verification_uri_complete === undefined
    ? { url: absolute(code.verification_uri), userCode: code.user_code }
    : { url: absolute(code.verification_uri_complete), userCode: code.user_code };
};

export const readSession = (panelUrl: string, token: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(`${panelUrl}/api/auth/get-session`).pipe(
        HttpClientRequest.bearerToken(token),
      ),
    );
    const body = yield* response.json;
    return yield* Schema.decodeUnknownEffect(SessionAnswer)(body);
  }).pipe(
    Effect.mapError(() =>
      failure(
        "the panel did not return a session for this token",
        "The session has expired or was signed out.",
        "Run scalia login again.",
      ),
    ),
  );

export type LoginResult = {
  readonly token: string;
  readonly orgId: string;
  readonly email: string;
};

export const deviceLogin = (input: {
  readonly panelUrl: string;
  readonly deviceName: string;
  readonly org?: string | undefined;
  // Shows the URL and code to the person at the terminal.
  readonly show: (verification: {
    readonly url: string;
    readonly userCode: string;
  }) => Effect.Effect<void>;
}): Effect.Effect<LoginResult, PlatError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const panelUrl = input.panelUrl.replace(/\/+$/, "");
    const code = yield* postJson(`${panelUrl}/api/auth/device/code`, {
      client_id: CLI_CLIENT_ID,
      device_name: input.deviceName,
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(DeviceCode)),
      Effect.mapError((error) => unreachable(panelUrl, error)),
    );
    yield* input.show(verificationOf(panelUrl, code));

    let interval = code.interval ?? 5;
    const deadline = Date.now() + code.expires_in * 1000;
    let token: string | undefined;
    while (token === undefined) {
      if (Date.now() > deadline)
        return yield* Effect.fail(
          failure(
            "the sign-in code expired",
            "Nobody approved it in time.",
            "Run scalia login again and approve the code.",
          ),
        );
      yield* Effect.sleep(Duration.seconds(interval));
      const answer = yield* postJson(`${panelUrl}/api/auth/device/token`, {
        grant_type: DEVICE_GRANT,
        device_code: code.device_code,
        client_id: CLI_CLIENT_ID,
      }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(TokenAnswer)),
        Effect.mapError((error) => unreachable(panelUrl, error)),
      );
      if ("access_token" in answer) token = answer.access_token;
      else if (answer.error === "slow_down") interval += 5;
      else if (answer.error !== "authorization_pending")
        return yield* Effect.fail(
          failure(
            answer.error === "access_denied"
              ? "the sign-in was denied"
              : `the sign-in failed (${answer.error})`,
            answer.error_description ?? "The panel refused the device code.",
            "Run scalia login again.",
          ),
        );
    }

    const session = yield* readSession(panelUrl, token);
    const orgId = input.org ?? session.session.activeOrganizationId ?? undefined;
    if (orgId === undefined)
      return yield* Effect.fail(
        failure(
          "this account has no single organization to work in",
          "It belongs to several organizations, or to none.",
          "Run scalia login --org <organization id> with the organization to use.",
        ),
      );
    return { token, orgId, email: session.user.email };
  });

// Signs the session out on the panel. A session that is already gone is not an error.
export const signOut = (panelUrl: string, token: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    yield* client.execute(
      HttpClientRequest.post(`${panelUrl}/api/auth/sign-out`).pipe(
        HttpClientRequest.bearerToken(token),
      ),
    );
  }).pipe(Effect.ignore);
