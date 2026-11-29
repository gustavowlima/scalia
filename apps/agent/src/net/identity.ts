// The VM's identity on the panel link (ADR-007, ADR-022). The certificate is the one the panel issued at registration
// (identity.json in the state directory). The key that matches it is sealed on the VM and agent-exec opens it on request,
// so agent-net holds it in memory only, for the TLS handshake. The link presents both as its client certificate (mTLS).
// Without a certificate the link does not start: the refusal says why and how to fix it.

import { type Duration, Effect, FileSystem, Layer, Schema } from "effect";
import * as Socket from "effect/socket/Socket";
import type { ExecLinkService } from "@/net/exec-link";
import type { Refusal } from "@/reconcile/types";
import { fail, message } from "@/reconcile/types";

export type IdentityRefusal = Refusal<"no-certificate" | "invalid-certificate" | "no-key">;

// The file the registration writes, atomically, once the panel has answered. It holds no key.
export const IdentityFile = Schema.Struct({
  vmId: Schema.String,
  certificatePem: Schema.String,
  panelVersion: Schema.String,
});

// What the link presents. `ca` is not set by the agent: the panel's certificate is trusted through the VM's system trust
// store (docs/operations/panel-proxy.md). Tests set it to trust a throwaway panel CA.
export type LinkTls = { readonly cert: string; readonly key: string; readonly ca?: string };

const CERTIFICATE_PEM =
  /^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

// agent-exec sends the key as base64 DER (PKCS#8). The TLS options take PEM, so the key is wrapped here.
export const pkcs8Pem = (der: string): string =>
  `-----BEGIN PRIVATE KEY-----\n${(der.match(/.{1,64}/g) ?? []).join("\n")}\n-----END PRIVATE KEY-----\n`;

const missing = (path: string): IdentityRefusal =>
  fail(
    "no-certificate",
    `this VM has no certificate yet (${path} does not exist), so the panel link does not start`,
    "set SCALIA_REGISTRATION_TOKEN to the token vm.createRegistrationToken returned, then start the agent again",
  ).error;

// Reads the certificate file and the key, and refuses with the cause and the fix when either is missing or unusable.
export const loadLinkTls = (
  identityPath: string,
  link: ExecLinkService,
): Effect.Effect<LinkTls, IdentityRefusal, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs
      .readFileString(identityPath)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound"
            ? Effect.fail(missing(identityPath))
            : Effect.fail(
                fail(
                  "no-certificate",
                  `could not read ${identityPath}: ${message(error)}`,
                  "check that the state directory is readable by the agent user",
                ).error,
              ),
        ),
      );
    const identity = yield* Effect.try({
      try: () => Schema.decodeUnknownSync(IdentityFile)(JSON.parse(text)),
      catch: (error) =>
        fail(
          "invalid-certificate",
          `${identityPath} is not an identity file: ${message(error)}`,
          "remove the file and register the VM again with a new token",
        ).error,
    });
    if (!CERTIFICATE_PEM.test(identity.certificatePem))
      return yield* Effect.fail(
        fail(
          "invalid-certificate",
          "the certificate in the identity file is not a PEM certificate",
          "remove the identity file and register the VM again with a new token",
        ).error,
      );
    const der = yield* link
      .identityKey()
      .pipe(
        Effect.mapError(
          (error): IdentityRefusal => ({ kind: "no-key", cause: error.cause, fix: error.fix }),
        ),
      );
    if (!BASE64.test(der))
      return yield* Effect.fail(
        fail(
          "no-key",
          "agent-exec sent an identity key that is not base64",
          "rebuild the image so agent-net and agent-exec come from the same build",
        ).error,
      );
    return { cert: identity.certificatePem, key: pkcs8Pem(der) };
  });

// The socket layer the link dials: a WebSocket that presents the VM's certificate (Bun's WebSocket takes the TLS options).
// The protocols and headers the RPC client asks for are kept.
export const mtlsWebSocket = (tls: LinkTls): Layer.Layer<Socket.WebSocketConstructor> =>
  Layer.succeed(Socket.WebSocketConstructor, (url, options) => {
    const protocols =
      typeof options === "string" || Array.isArray(options) ? options : options?.protocols;
    const headers =
      typeof options === "object" && !Array.isArray(options) ? options.headers : undefined;
    return new WebSocket(url, {
      ...(protocols === undefined ? {} : { protocols }),
      ...(headers === undefined ? {} : { headers }),
      tls: { cert: tls.cert, key: tls.key, ...(tls.ca === undefined ? {} : { ca: tls.ca }) },
    });
  });

// Ends once the identity file's contents differ from what they were when it started (bug link-stale-identity): a renewal or a
// re-enrollment (spec vm-reenroll) rewrites the file, and the panel link must reconnect with the new certificate. An unreadable
// file reads as empty, so a file that disappears also ends the watch.
// ponytail: polled, not inotify; a renewal reaches the link within one interval, which is far inside the certificate's life.
export const identityChanged = (
  identityPath: string,
  every: Duration.Input,
): Effect.Effect<void, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const read = fs.readFileString(identityPath).pipe(Effect.orElseSucceed(() => ""));
    const first = yield* read;
    while ((yield* read) === first) yield* Effect.sleep(every);
  });
