// The agent-net process (ADR-007): unprivileged, the one that talks to the panel. It runs as scalia-agent and never runs a
// privileged command itself. Every operation, every query and every key goes to agent-exec over the exec socket
// (net/exec-link.ts). Order matters: boot recovery runs first, from the saved state and the sealed secrets, so the replicas
// come back while the panel is unreachable. Then the VM registers once (if it has no identity yet), and the panel link
// (mTLS, wss only), the DNS server (if configured) run until SIGTERM or SIGINT stops them.
// Every line the agent writes is redacted first. It runs as the Podman service packaging/agent/quadlet/scalia-agent-net.container.

import { BunHttpClient, BunServices } from "@effect/platform-bun";
import {
  AGENT_SYNC_PATH,
  AgentRpc,
  type VaultProvisionOperation,
  VaultProvisionOperation as VaultProvisionSchema,
} from "@scalia/contracts";
import {
  Cause,
  Clock,
  Effect,
  FileSystem,
  Layer,
  ManagedRuntime,
  Option,
  Path,
  Schedule,
  Schema,
} from "effect";
import type { HttpClient } from "effect/http";
import { RpcClient } from "effect/rpc";
import { Redactor } from "@/exec/redact";
import { followReplicas } from "@/logs/follow";
import { LogWindows } from "@/logs/window";
import { runBackupFactsPush } from "@/net/backup-facts-push";
import { mtlsHttpClient, panelTrustHttpClient, sendBootReport } from "@/net/boot-report";
import {
  addressSetStore,
  dnsSocketLayer,
  serveDns,
  serveGateways,
  upstreamFromResolvConf,
} from "@/net/dns";
import { type ExecLinkService, makeExecLink, retryingLink } from "@/net/exec-link";
import { type LogLevel, makeSyncHandlers } from "@/net/handlers";
import { identityChanged, type LinkTls, loadLinkTls } from "@/net/identity";
import { runLogPush } from "@/net/logs-push";
import { runMetricsPush } from "@/net/metrics-push";
import { registerVm, registrationNeed } from "@/net/registration";
import { renewalRound } from "@/net/renew-loop";
import { clientLayer, RECONNECT, runSync, type SessionError, SyncHandlers } from "@/net/sync";
import { bootRecovery, type SealedSecrets, sealedSecretsOver } from "@/reconcile/boot";
import { execExecutor } from "@/reconcile/executor";
import {
  createDesiredStateStore,
  type DesiredStateStore,
  writeTextAtomic,
} from "@/reconcile/store";
import type { Executor, Result } from "@/reconcile/types";
import { message } from "@/reconcile/types";
import { AGENT_STATE_DIR, IDENTITY_FILE, VAULT_MARKER_FILE } from "@/state-dir";

export type AgentConfig = {
  // The panel's base URL. Only https: the registration token and the mTLS link both need it (refused otherwise).
  readonly panelUrl: string;
  readonly stateDir: string;
  readonly execSocket: string;
  readonly dnsBind: { readonly address: string; readonly port: number } | undefined;
  // Read from the environment only: a flag would show the token in the process list.
  readonly registrationToken: string | undefined;
  // The PEM file of the CA that signed the panel's certificate, for a panel under a private CA (SCALIA_PANEL_CA_FILE). Unset
  // trusts the system store.
  readonly panelCaFile?: string;
  // The sealed vault's backend, sent to agent-exec on the first start (SCALIA_VAULT, default luks; see loadConfig).
  readonly vault: VaultProvisionOperation;
  // spec registry-pull: the image registry the VM presents its certificate to (SCALIA_REGISTRY_HOST, hostname[:port]); unset
  // writes no registry credentials. agent-exec checks the form.
  readonly registryHost?: string;
};

export type ConfigRefusal = { readonly cause: string; readonly fix: string };

const FLAGS = ["panel-url", "state-dir", "exec-socket", "dns-bind"] as const;
const DEFAULT_PANEL_URL = "https://127.0.0.1:8443";
const DEFAULT_EXEC_SOCKET = "/run/scalia/agent-exec.sock";

const refuseConfig = (cause: string, fix: string): Result<never, ConfigRefusal> => ({
  ok: false,
  error: { cause, fix },
});

// Reads `--name=value` flags. Flags win over the environment; the defaults are local, so a bare start never reaches
// a remote panel by accident.
const flagValues = (argv: ReadonlyArray<string>): Result<Record<string, string>, ConfigRefusal> => {
  const values: Record<string, string> = {};
  for (const arg of argv) {
    const match = /^--([a-z-]+)=(.*)$/.exec(arg);
    if (!match || !(FLAGS as ReadonlyArray<string>).includes(match[1] ?? ""))
      return refuseConfig(
        `unknown argument "${arg}"`,
        `use ${FLAGS.map((f) => `--${f}=<value>`).join(" ")}`,
      );
    values[match[1] ?? ""] = match[2] ?? "";
  }
  return { ok: true, value: values };
};

// Pure: the config from the environment and the flags. Every bad value is refused with its cause and fix.
export const loadConfig = (
  env: Readonly<Record<string, string | undefined>>,
  argv: ReadonlyArray<string>,
): Result<AgentConfig, ConfigRefusal> => {
  const flags = flagValues(argv);
  if (!flags.ok) return flags;
  const pick = (flag: string, variable: string, fallback: string) =>
    flags.value[flag] ?? env[variable] ?? fallback;

  const panelUrl = pick("panel-url", "SCALIA_PANEL_URL", DEFAULT_PANEL_URL);
  let parsed: URL;
  try {
    parsed = new URL(panelUrl);
  } catch {
    return refuseConfig(
      `panel URL "${panelUrl}" is not a URL`,
      "set SCALIA_PANEL_URL to the panel's base URL, for example https://panel.example.com:8443",
    );
  }
  // https only, http: and ws: included: the registration token and the link's certificate must not travel in clear.
  if (parsed.protocol !== "https:")
    return refuseConfig(
      `panel URL "${panelUrl}" must use https (it uses ${parsed.protocol})`,
      "set SCALIA_PANEL_URL to an https:// address, for example https://panel.example.com:8443 (the link is wss:// by itself)",
    );

  const stateDir = pick("state-dir", "SCALIA_STATE_DIR", AGENT_STATE_DIR);
  const execSocket = pick("exec-socket", "SCALIA_EXEC_SOCKET", DEFAULT_EXEC_SOCKET);
  for (const [name, value] of [
    ["state directory", stateDir],
    ["exec socket", execSocket],
  ] as const)
    if (!value.startsWith("/"))
      return refuseConfig(
        `the ${name} "${value}" is not an absolute path`,
        `give the ${name} as an absolute path`,
      );
  // The state directory is one value shared with agent-exec, whose disk wipe reads identity.json in it (state-dir.ts).
  if (stateDir !== AGENT_STATE_DIR)
    return refuseConfig(
      `the state directory "${stateDir}" is not ${AGENT_STATE_DIR}, the directory agent-exec's disk wipe reads the VM certificate from`,
      `remove --state-dir and SCALIA_STATE_DIR, or set them to ${AGENT_STATE_DIR}: the state directory is not configurable`,
    );

  const dnsText = flags.value["dns-bind"] ?? env.SCALIA_DNS_BIND;
  let dnsBind: AgentConfig["dnsBind"];
  if (dnsText !== undefined && dnsText !== "") {
    const match = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(dnsText);
    const port = Number(match?.[2]);
    if (!match || !Number.isInteger(port) || port < 1 || port > 65535)
      return refuseConfig(
        `DNS bind "${dnsText}" is not IPv4 address:port`,
        "set SCALIA_DNS_BIND to the gateway of the bridge, for example 10.96.0.1:53",
      );
    dnsBind = { address: match[1] ?? "", port };
  }

  // The sealed vault's backend (ADR-019). Unset means luks: the strongest choice, which needs a usable TPM. file needs its confirm
  // word, which the contract checks; none records that the VM has no vault. Any other value is refused here with the fix.
  const option =
    env.SCALIA_VAULT === undefined || env.SCALIA_VAULT === "" ? "luks" : env.SCALIA_VAULT;
  const confirm =
    env.SCALIA_VAULT_CONFIRM === undefined || env.SCALIA_VAULT_CONFIRM === ""
      ? undefined
      : env.SCALIA_VAULT_CONFIRM;
  const vault = Schema.decodeUnknownOption(VaultProvisionSchema)({
    op: "vault.provision",
    option,
    ...(confirm === undefined ? {} : { confirm }),
  });
  if (Option.isNone(vault))
    return refuseConfig(
      `SCALIA_VAULT "${option}" is not a vault choice, or file has no confirm word (SCALIA_VAULT_CONFIRM)`,
      "set SCALIA_VAULT to luks (the default, needs a usable TPM), tpm2 (needs a usable TPM), file (which also needs SCALIA_VAULT_CONFIRM=root-disk-file-vault), or none (no vault)",
    );

  const token = env.SCALIA_REGISTRATION_TOKEN;
  return {
    ok: true,
    value: {
      panelUrl: panelUrl.replace(/\/$/, ""),
      stateDir,
      execSocket,
      dnsBind,
      registrationToken: token === undefined || token === "" ? undefined : token,
      ...(env.SCALIA_PANEL_CA_FILE === undefined || env.SCALIA_PANEL_CA_FILE === ""
        ? {}
        : { panelCaFile: env.SCALIA_PANEL_CA_FILE }),
      vault: vault.value,
      ...(env.SCALIA_REGISTRY_HOST === undefined || env.SCALIA_REGISTRY_HOST === ""
        ? {}
        : { registryHost: env.SCALIA_REGISTRY_HOST }),
    },
  };
};

// The durable parts of the boot state and of the identity, all under the state directory. `vault` is written once agent-exec
// has answered vault.provision, so a later start does not send it again.
const paths = (config: AgentConfig) => ({
  desired: `${config.stateDir}/desired.json`,
  cursor: `${config.stateDir}/sync-cursor.json`,
  identity: `${config.stateDir}/${IDENTITY_FILE}`,
  vault: `${config.stateDir}/${VAULT_MARKER_FILE}`,
});

// The panel link runs on wss when the panel is https; the path is the contract's.
// How often the renewal round looks at the certificate; renewal itself starts at half the 24 h lifetime.
const RENEWAL_CHECK = "30 minutes";

const syncUrl = (config: AgentConfig): string =>
  `${config.panelUrl.replace(/^https/, "wss")}${AGENT_SYNC_PATH}`;

// Everything the agent needs that tests replace: the state store, the executor, the secrets step and the exec link.
export type AgentDeps = {
  readonly store: DesiredStateStore;
  readonly executor: Executor;
  readonly sealed: SealedSecrets;
  readonly link: ExecLinkService;
  // Tests only: the CA that signed a throwaway panel certificate. Production leaves it unset and trusts the system store.
  readonly panelCa?: string;
};

export const liveDeps = (config: AgentConfig, link: ExecLinkService): AgentDeps => ({
  store: createDesiredStateStore(paths(config).desired),
  executor: execExecutor(link),
  sealed: sealedSecretsOver(link),
  link,
});

// How often the connection loops check identity.json for a renewed or re-enrolled certificate (bug link-stale-identity).
const IDENTITY_POLL = "10 seconds";

const RESTART = Schedule.min([
  Schedule.exponential("500 millis", 2),
  Schedule.spaced("30 seconds"),
]);
const REGISTER_RETRY = Schedule.min([
  Schedule.exponential("1 second", 2),
  Schedule.spaced("60 seconds"),
]);

class Restart {
  readonly _tag = "Restart";
}

// Logs a line at its level, with every exact secret the process knows redacted from it.
const logRedacted = (level: LogLevel, text: string): Effect.Effect<void, never, Redactor> =>
  Effect.gen(function* () {
    const redactor = yield* Redactor;
    const safe = yield* redactor.text(text);
    if (level === "error") yield* Effect.logError(safe);
    else if (level === "warn") yield* Effect.logWarning(safe);
    else yield* Effect.logInfo(safe);
  });

// Restarts a long-running part of the process after a failure, with backoff, and says why. A defect counts as a failure:
// the part comes back, and the rest of the process keeps running.
const supervise = <R>(
  name: string,
  say: (level: LogLevel, text: string) => Effect.Effect<void>,
  run: Effect.Effect<never, unknown, R>,
): Effect.Effect<never, never, R> =>
  run.pipe(
    Effect.catchCause((cause) =>
      say("error", `${name} stopped: ${Cause.pretty(cause)}. Restarting with backoff.`).pipe(
        Effect.andThen(Effect.fail(new Restart())),
      ),
    ),
    Effect.retry({ schedule: RESTART }),
    // The schedule never ends, so the restart failure cannot escape; orDie records that in the type.
    Effect.orDie,
    Effect.andThen(Effect.never),
  );

export const runAgent = (
  config: AgentConfig,
  deps: AgentDeps,
): Effect.Effect<
  never,
  never,
  Redactor | FileSystem.FileSystem | Path.Path | HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const redactor = yield* Redactor;
    const say = (level: LogLevel, text: string) =>
      logRedacted(level, text).pipe(Effect.provideService(Redactor, redactor));
    const files = paths(config);

    // 1. Boot from local state. A failure here is reported and never stops the panel link.
    yield* Effect.promise(() => bootRecovery(deps.store, deps.executor, deps.sealed, 0)).pipe(
      Effect.flatMap((booted): Effect.Effect<void> => {
        if (!booted.ok)
          return say(
            "error",
            `boot could not use the saved state: ${booted.error.cause}. Fix: ${booted.error.fix}`,
          );
        if (booted.value.kind === "no-saved-state") {
          const secrets = booted.value.secrets;
          return secrets.status === "failed"
            ? say(
                "warn",
                `boot: no saved state, and the sealed secrets were not restored: ${secrets.cause}. Fix: ${secrets.fix}`,
              )
            : say(
                "info",
                "boot: no saved state; sealed secrets restored; the panel sends the replicas",
              );
        }
        const failed = booted.value.steps.filter((step) => step.status === "failed");
        const reports = failed.map((step) =>
          say("warn", `boot step ${step.name} failed: ${step.cause}. Fix: ${step.fix}`),
        );
        return Effect.all(
          [
            say(
              "info",
              `boot applied saved state version ${booted.value.version} (${booted.value.steps.length} steps)`,
            ),
            ...reports,
          ],
          { discard: true },
        );
      }),
      Effect.catchCause((cause) =>
        say("error", `boot failed: ${Cause.pretty(cause)}. Fix: check the state directory`),
      ),
    );

    // The CA the registration and the link trust: the test's, else the file SCALIA_PANEL_CA_FILE names, else none (the system store). A file that
    // cannot be read fails the link (supervise logs the cause and restarts it); it never falls back to the system store.
    const panelCa = Effect.gen(function* () {
      if (deps.panelCa !== undefined) return deps.panelCa;
      if (config.panelCaFile === undefined) return undefined;
      const fs = yield* FileSystem.FileSystem;
      return yield* fs.readFileString(config.panelCaFile).pipe(
        Effect.mapError(
          () =>
            new Error(
              `the panel CA file ${config.panelCaFile} cannot be read. Fix: check SCALIA_PANEL_CA_FILE names the CA's PEM file`,
            ),
        ),
        Effect.orDie,
      );
    });
    // 2. Registration, once: a VM without an identity needs its token. The keys are made by agent-exec; this process sends
    // only their public halves. Retried with backoff until the panel accepts the token.
    const register = Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // spec vm-reenroll: an identity whose certificate expired (or cannot be read) is enrolled again with a new token.
      const stored = yield* fs
        .readFileString(files.identity)
        .pipe(Effect.option, Effect.map(Option.getOrUndefined));
      const need = registrationNeed(stored, new Date(yield* Clock.currentTimeMillis));
      if (need === "valid")
        return yield* say("info", `registered: identity at ${path.basename(files.identity)}`);
      if (config.registrationToken === undefined)
        return yield* say(
          "warn",
          need === "register"
            ? "this VM has no identity and no registration token. Fix: set SCALIA_REGISTRATION_TOKEN to the token vm.createRegistrationToken returned, then start the agent again"
            : "this VM's certificate has expired, so it cannot reach the panel. Fix: issue a token for it with `scalia vm token --vm <name>`, set SCALIA_REGISTRATION_TOKEN to it, then start the agent again",
        );
      const attempt = Effect.gen(function* () {
        // The registration trusts the panel's CA as the link does (bug registration-panel-ca).
        const reply = yield* registerVm({
          panelUrl: config.panelUrl,
          token: config.registrationToken ?? "",
          link: deps.link,
        }).pipe(Effect.provide(panelTrustHttpClient(yield* panelCa)));
        const written = yield* writeTextAtomic(
          files.identity,
          JSON.stringify({
            vmId: reply.vmId,
            certificatePem: reply.certificatePem,
            panelVersion: reply.panelVersion,
          }),
        );
        if (!written.ok)
          return yield* Effect.fail({ cause: written.error.cause, fix: written.error.fix });
        yield* say("info", `registered as ${reply.vmId} with panel ${reply.panelVersion}`);
      });
      yield* attempt.pipe(
        Effect.tapError((error) =>
          say(
            "warn",
            `registration refused: ${error.cause}. Fix: ${error.fix}. Retrying with backoff.`,
          ),
        ),
        Effect.retry({ schedule: REGISTER_RETRY }),
        Effect.catch(() => Effect.void),
      );
    });

    // 2b. The vault (ADR-019). The first start sends the configured vault.provision to agent-exec until it answers, and the answer
    // is kept in a marker file. A marker that exists is done: the disk wipe writes one too ({"option":"wiped"}), so a wiped VM
    // is not provisioned again by its next start. A refusal (no usable TPM, a record that names another backend) is logged with
    // its cause and fix and retried with backoff. The panel link does not wait for it.
    const provision = Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const done = yield* fs.exists(files.vault).pipe(Effect.orElseSucceed(() => false));
      if (done) return;
      yield* deps.link.operation(config.vault).pipe(
        Effect.tapError((error) =>
          say(
            "warn",
            `vault not provisioned: ${error.cause}. Fix: ${error.fix}. Retrying with backoff.`,
          ),
        ),
        Effect.retry({ schedule: REGISTER_RETRY }),
        // The schedule never ends, so the failure cannot escape; the catch records that in the type.
        Effect.catch(() => Effect.void),
      );
      const written = yield* writeTextAtomic(
        files.vault,
        JSON.stringify({ option: config.vault.option }),
      );
      if (!written.ok)
        return yield* say(
          "warn",
          `vault provisioned but its marker was not written: ${written.error.cause}. Fix: ${written.error.fix}`,
        );
      yield* say("info", `vault provisioned with option ${config.vault.option}`);
    });

    // 3. The panel link: wss with the VM's certificate (mTLS). It does not start without one: the refusal says why and how
    // to fix it, and the link retries until registration has written the certificate.
    // One address-set store for both: the sync handlers write it, the DNS server reads it.
    const addressSets = addressSetStore();
    const handlers = yield* makeSyncHandlers({
      store: deps.store,
      executor: deps.executor,
      link: deps.link,
      addressSets,
      say,
    });
    const certificate = loadLinkTls(files.identity, deps.link).pipe(
      Effect.tapError((refusal) =>
        say(
          "warn",
          `panel link not started: ${refusal.cause}. Fix: ${refusal.fix}. Retrying with backoff.`,
        ),
      ),
      Effect.retry({ schedule: RESTART }),
      Effect.orDie,
    );
    // The boot report (T073), sent at each session with the panel over the link's identity. A failure is logged and the
    // session goes on: the next session sends it again.
    const bootReport = (identity: LinkTls) =>
      sendBootReport({ panelUrl: config.panelUrl, link: deps.link }).pipe(
        Effect.provide(mtlsHttpClient(identity)),
        Effect.matchEffect({
          onFailure: (error) =>
            say("warn", `boot report not sent: ${error.cause}. Fix: ${error.fix}`),
          onSuccess: (reply) =>
            say("info", `boot report accepted: the panel reports this VM as ${reply.state}`),
        }),
      );
    const tlsOf = (identity: LinkTls, ca: string | undefined): LinkTls =>
      ca === undefined ? identity : { ...identity, ca };
    // A connection loop runs with the identity as it is now, and starts again whenever identity.json changes (bug
    // link-stale-identity): a renewed certificate, or a re-enrollment (spec vm-reenroll), reaches every connection.
    const withIdentity = <E, R>(use: (identity: LinkTls) => Effect.Effect<never, E, R>) =>
      Effect.forever(
        Effect.gen(function* () {
          const identity = yield* certificate;
          yield* Effect.raceFirst(use(identity), identityChanged(files.identity, IDENTITY_POLL));
        }),
      );
    const link = supervise(
      "panel link",
      say,
      withIdentity((identity) =>
        Effect.gen(function* () {
          const tls = tlsOf(identity, yield* panelCa);
          return yield* runSync({
            url: syncUrl(config),
            cursorPath: files.cursor,
            tls,
            boot: Effect.void,
            report: (error: SessionError) =>
              say(
                "warn",
                `panel link ${syncUrl(config)} is down: ${error.cause}. Fix: ${error.fix}. Retrying with backoff.`,
              ),
            onSession: bootReport(tls),
          }).pipe(Effect.provideService(SyncHandlers, handlers));
        }),
      ),
    );

    // Internal DNS (T051): a listener on each pair bridge's gateway, which the replica units name with DNS=. Names outside .internal
    // from a replica go to the host's resolver. SCALIA_DNS_BIND serves one fixed address instead (development and tests).
    const resolvConf = yield* FileSystem.FileSystem.pipe(
      Effect.flatMap((fs) => fs.readFileString("/etc/resolv.conf")),
      Effect.orElseSucceed(() => ""),
    );
    const upstream = upstreamFromResolvConf(resolvConf);
    const bind = config.dnsBind;
    const dns = supervise(
      "DNS server",
      say,
      bind === undefined
        ? serveGateways(
            () => addressSets.current(),
            upstream,
            (message) => say("warn", message),
          )
        : serveDns(() => addressSets.current(), upstream).pipe(
            Effect.provide(dnsSocketLayer(bind)),
            Effect.scoped,
          ),
    );

    yield* say(
      "info",
      `agent-net started: panel ${config.panelUrl}, exec socket ${config.execSocket}`,
    );
    // The logs (ADR-034): a follower per running replica reads its newest lines through the exec socket, and the push sends
    // each window to the panel over its own connection. Neither waits for registration, because the replicas run from boot.
    const logs = supervise(
      "log followers",
      say,
      followReplicas({
        link: deps.link,
        interval: "1 second",
        retry: RESTART,
        tick: "2 seconds",
        say,
      }),
    );
    const logPush = supervise(
      "log push",
      say,
      withIdentity((identity) =>
        Effect.gen(function* () {
          return yield* runLogPush({
            url: syncUrl(config),
            tls: tlsOf(identity, yield* panelCa),
            say: (text) => say("warn", text),
            retry: RECONNECT,
          });
        }),
      ),
    );

    // The metrics (ADR-034, T079): the counters of each replica, read through the exec socket and pushed every round.
    const metricsPush = supervise(
      "metrics push",
      say,
      withIdentity((identity) =>
        Effect.gen(function* () {
          return yield* runMetricsPush({
            link: deps.link,
            url: syncUrl(config),
            tls: tlsOf(identity, yield* panelCa),
            say: (text) => say("warn", text),
            retry: RECONNECT,
          });
        }),
      ),
    );

    // The backup facts of each managed database (spec 005-database-backup-reliability, FR-008): read through the exec socket and pushed
    // every minute, so the panel knows the last backup, the archive lag and a WAL drop.
    const backupFactsPush = supervise(
      "backup facts push",
      say,
      withIdentity((identity) =>
        Effect.gen(function* () {
          return yield* runBackupFactsPush({
            link: deps.link,
            url: syncUrl(config),
            tls: tlsOf(identity, yield* panelCa),
            say: (text) => say("warn", text),
            retry: RECONNECT,
          });
        }),
      ),
    );

    // The registry credentials (spec registry-pull): written from the current certificate at start and after every renewal or
    // re-enrollment (withIdentity restarts this when identity.json changes), then nothing until the next change.
    const registryHost = config.registryHost;
    const registry =
      registryHost === undefined
        ? Effect.void
        : supervise(
            "registry credentials",
            say,
            withIdentity((identity) =>
              deps.link
                .registryCredentials(registryHost, identity.cert)
                .pipe(
                  Effect.andThen(say("info", `registry credentials written for ${registryHost}`)),
                  Effect.andThen(Effect.never),
                ),
            ),
          );

    // The certificate renewal (T028): the identity lives 24 h, so it is renewed over the link once half its life has passed.
    // Each round reads the current certificate, so a renewed one is presented from the next round and connection on.
    const renewal = supervise(
      "certificate renewal",
      say,
      Effect.forever(
        Effect.gen(function* () {
          const identity = yield* certificate;
          const tls = tlsOf(identity, yield* panelCa);
          const renew = (csrPublicKeyPem: string) =>
            Effect.scoped(
              RpcClient.make(AgentRpc).pipe(
                Effect.flatMap((client) => client["agent.renew"]({ csrPublicKeyPem })),
              ),
            ).pipe(Effect.provide(clientLayer(syncUrl(config), tls)));
          const outcome = yield* renewalRound({
            identityPath: files.identity,
            link: deps.link,
            renew,
            now: new Date(),
          });
          if (outcome.kind === "renewed")
            yield* say(
              "info",
              `certificate renewed; valid until ${outcome.notAfter.toISOString()}`,
            );
          if (outcome.kind === "failed")
            yield* say("warn", `certificate not renewed: ${outcome.cause}. Fix: ${outcome.fix}`);
          yield* Effect.sleep(RENEWAL_CHECK);
        }),
      ),
    );

    yield* Effect.all(
      [
        register,
        provision,
        link,
        dns,
        logs,
        logPush,
        metricsPush,
        backupFactsPush,
        renewal,
        registry,
      ],
      {
        concurrency: "unbounded",
      },
    );
    return yield* Effect.never;
  }).pipe(Effect.provide(LogWindows.layer));

// The process entry: the unprivileged runtime (no host services, no vault, no command runner), one Redactor for
// everything, and SIGTERM/SIGINT as a clean stop. Resolves with the exit code.
export const main = async (
  argv: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> => {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(BunServices.layer, BunHttpClient.layer, Redactor.layer),
  );
  try {
    const config = loadConfig(env, argv);
    if (!config.ok) {
      await runtime.runPromise(
        logRedacted(
          "error",
          `configuration refused: ${config.error.cause}. Fix: ${config.error.fix}`,
        ),
      );
      return 2;
    }
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    // agent-exec may not listen yet when agent-net starts at boot: every call retries an unreachable socket (EXEC_SOCKET_RETRY).
    const link = retryingLink(makeExecLink(config.value.execSocket));
    try {
      await runtime.runPromise(runAgent(config.value, liveDeps(config.value, link)), {
        signal: controller.signal,
      });
      return 0;
    } catch (error) {
      if (controller.signal.aborted) {
        await runtime.runPromise(logRedacted("info", "agent-net stopped on a signal"));
        return 0;
      }
      await runtime.runPromise(logRedacted("error", `agent-net failed: ${message(error)}`));
      return 1;
    }
  } finally {
    await runtime.dispose();
  }
};

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), process.env);
