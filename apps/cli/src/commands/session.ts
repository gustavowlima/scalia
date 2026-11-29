import { hostname } from "node:os";
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { PlatError } from "@/client";
import { emit, runCommand } from "@/commands/output";
import {
  type PlatConfigError,
  readConfig as readStoredConfig,
  writeConfig as writeStoredConfig,
} from "@/config";
import { deviceLogin, readSession, signOut } from "@/session";

// The config file's errors carry the same message, cause and fix; commands report one error type.
const asPlat = (error: PlatConfigError) =>
  new PlatError({ message: error.message, cause: String(error.cause), fix: error.fix });
const readConfig = readStoredConfig.pipe(Effect.mapError(asPlat));
const writeConfig = (config: Parameters<typeof writeStoredConfig>[0]) =>
  writeStoredConfig(config).pipe(Effect.mapError(asPlat));

const notLoggedIn = () =>
  new PlatError({
    message: "this CLI is not signed in to a panel",
    cause: "No panel token is stored in the config.",
    fix: "Run scalia login --panel https://<panel>.",
  });

// scalia login: the device flow. The token and the organization are stored in the config file (0600, in a 0700 directory).
export const login = Command.make(
  "login",
  {
    panel: Flag.optional(
      Flag.String("panel").pipe(Flag.withDescription("Panel URL, e.g. https://panel.example.com")),
    ),
    org: Flag.optional(
      Flag.String("org").pipe(
        Flag.withDescription("Organization id, when the account has several"),
      ),
    ),
    deviceName: Flag.String("device-name").pipe(
      Flag.withDefault(hostname().slice(0, 80)),
      Flag.withDescription("Name shown on the approval page"),
    ),
  },
  ({ panel, org, deviceName }) =>
    runCommand("login", (json) =>
      Effect.gen(function* () {
        const stored = yield* readConfig;
        const panelUrl = Option.getOrUndefined(panel) ?? stored.panelUrl;
        if (panelUrl === undefined)
          return yield* Effect.fail(
            new PlatError({
              message: "no panel URL",
              cause: "scalia login needs to know which panel to sign in to.",
              fix: "Pass --panel https://<panel>.",
            }),
          );
        const result = yield* deviceLogin({
          panelUrl,
          deviceName,
          org: Option.getOrUndefined(org),
          show: ({ url, userCode }) =>
            emit(json, "login pending", { url, userCode }, [
              `Open ${url} in a browser where you are signed in to the panel,`,
              `check that it shows the code ${userCode}, and approve it.`,
            ]),
        }).pipe(Effect.provide(FetchHttpClient.layer));
        yield* writeConfig({ panelUrl, panelToken: result.token, orgId: result.orgId });
        yield* emit(json, "login", { email: result.email, orgId: result.orgId }, [
          `Signed in as ${result.email} (organization ${result.orgId}).`,
        ]);
      }),
    ),
).pipe(Command.withDescription("Sign in to a panel by approving a code in the browser."));

export const logout = Command.make("logout", {}, () =>
  runCommand("logout", (json) =>
    Effect.gen(function* () {
      const stored = yield* readConfig;
      if (stored.panelUrl !== undefined && stored.panelToken !== undefined)
        yield* signOut(stored.panelUrl, stored.panelToken).pipe(
          Effect.provide(FetchHttpClient.layer),
        );
      yield* writeConfig(stored.panelUrl === undefined ? {} : { panelUrl: stored.panelUrl });
      yield* emit(json, "logout", {}, ["Signed out. The token was removed from this machine."]);
    }),
  ),
).pipe(Command.withDescription("Sign out and remove the stored token."));

export const whoami = Command.make("whoami", {}, () =>
  runCommand("whoami", (json) =>
    Effect.gen(function* () {
      const stored = yield* readConfig;
      if (stored.panelUrl === undefined || stored.panelToken === undefined)
        return yield* Effect.fail(notLoggedIn());
      const session = yield* readSession(stored.panelUrl, stored.panelToken).pipe(
        Effect.provide(FetchHttpClient.layer),
      );
      yield* emit(
        json,
        "whoami",
        { email: session.user.email, panelUrl: stored.panelUrl, orgId: stored.orgId },
        [
          `${session.user.email} on ${stored.panelUrl}${stored.orgId === undefined ? "" : ` (organization ${stored.orgId})`}`,
        ],
      );
    }),
  ),
).pipe(Command.withDescription("Show the account this CLI is signed in as."));
