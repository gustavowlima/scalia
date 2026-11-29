// Edge Caddy config (T061, ADR-010, ADR-025). The panel sends the full Caddy JSON in one caddy.reload operation. The
// agent writes it to a file under the Caddy state directory first, so the edge can start from that file after a
// reboot without the panel: the Caddy unit runs `caddy run --config <that file>`, and the admin socket is only for
// reloads. A reload that Caddy refuses restores the previous file, so the next boot never reads a config that failed.
//
// Certificates are not in this file: the config points at them through the Caddy storage root under CADDY_DIR, which
// stays on the disk across reboots (ADR-025, FR-064).

import { Effect, FileSystem, type Path } from "effect";
import { CommandRunner } from "@/exec/command";
import { writeTextAtomic } from "@/reconcile/store";
import type { Refusal, Result } from "@/reconcile/types";
import { fail } from "@/reconcile/types";

// Under agent-exec's own state, not /var/lib/scalia (owned by agent-net).
export const CADDY_DIR = "/var/lib/scalia-exec/caddy";
export const CADDY_CONFIG_PATH = `${CADDY_DIR}/config.json`;
// The admin API listens on this socket; the config the panel sends sets the same address in its admin block. It lives in
// the edge unit's runtime directory (/run/caddy, owned by the caddy user): the caddy user cannot create files in
// /run/scalia, which agent-exec owns as root. The unit's RuntimeDirectory is caddy, so it is not nested under /run/scalia.
export const CADDY_ADMIN_SOCKET = "/run/caddy/admin.sock";
export const CADDY_ADMIN_ADDRESS = `unix/${CADDY_ADMIN_SOCKET}`;
const CADDY_UNIT = "scalia-caddy.service";

export type CaddyRefusal = Refusal<"caddy-io" | "caddy-reload">;

// The Podman service Caddy runs as (packaging/agent/quadlet/scalia-caddy.container): the host has no caddy binary, so its CLI
// runs inside the container, where the config and certificate paths are mounted at the host's paths (spec os-agnostic-hosts).
export const CADDY_CONTAINER = "scalia-caddy";

// The reload command for a config file that is already in place. Pure: the plan the runner executes. No --adapter: JSON
// is Caddy's native format, and `--adapter json` is refused as an unrecognized adapter (checked on Caddy 2.6.2 and 2.11.4).
// --force: Caddy skips a reload whose JSON is unchanged, so new certificate files behind load_files would never be read.
export const caddyReloadArgv = (configPath: string): ReadonlyArray<string> => [
  "podman",
  "exec",
  CADDY_CONTAINER,
  "caddy",
  "reload",
  "--config",
  configPath,
  "--address",
  CADDY_ADMIN_ADDRESS,
  "--force",
];

// Writes the config, then asks the running Caddy to load it. If the file cannot be written or Caddy refuses the
// config, the previous file comes back and the refusal says so: the running config is unchanged either way.
export const applyCaddyConfig = (
  config: Readonly<Record<string, unknown>>,
  configPath: string = CADDY_CONFIG_PATH,
): Effect.Effect<
  Result<void, CaddyRefusal>,
  never,
  CommandRunner | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const runner = yield* CommandRunner;
    const previous = yield* fs.readFileString(configPath).pipe(
      Effect.map((text): string | undefined => text),
      Effect.catch(() => Effect.succeed<string | undefined>(undefined)),
    );
    const written = yield* writeTextAtomic(configPath, JSON.stringify(config));
    if (!written.ok) return fail("caddy-io", written.error.cause, written.error.fix);
    const reload = yield* runner.run(caddyReloadArgv(configPath));
    if (reload.exitCode === 0) return { ok: true, value: undefined };
    // No running Caddy (a fresh edge: the unit waits for a config file, bug edge-caddy-first-config): the unit starts from the
    // config. Caddy refuses a config it cannot load by not starting, and the config is put back as below.
    if (!(yield* fs.exists(CADDY_ADMIN_SOCKET).pipe(Effect.orElseSucceed(() => false)))) {
      const started = yield* runner.run(["systemctl", "start", CADDY_UNIT]);
      if (started.exitCode === 0) return { ok: true, value: undefined };
    }
    // Put the previous file back, so the next boot starts from the config that is still running.
    if (previous === undefined) yield* fs.remove(configPath, { force: true }).pipe(Effect.ignore);
    else yield* writeTextAtomic(configPath, previous).pipe(Effect.ignore);
    return fail(
      "caddy-reload",
      `caddy refused the config and kept the running one: ${reload.output}`,
      "fix the config the panel generated; the previous file is restored",
    );
  });
