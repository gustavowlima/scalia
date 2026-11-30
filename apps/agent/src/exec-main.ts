// The agent-exec entrypoint (ADR-007): the one root process of the agent. It serves the exec socket, and it runs what
// agent-net asks for over that socket, nothing else. It refuses to start, with the cause and the fix, when it is not root
// or when the agent-net group does not exist. The unit is packaging/agent/systemd/scalia-agent-exec.service.
// Settings are environment variables only; a flag would not be read, so an argument is refused.

import { EXEC_SOCKET_PATH } from "@scalia/contracts";
import { Effect, FileSystem } from "effect";
import { hostRuntime, reapplyMesh } from "@/exec/agent-exec";
import { refreshDatabaseConfigs } from "@/exec/database";
import { serveExecSocket } from "@/exec/exec-socket";
import type { Result } from "@/reconcile/types";

// The group that agent-net runs in (sysusers.d creates it with the user). Only its members may reach the socket.
export const DEFAULT_AGENT_GROUP = "scalia-agent";

export type ExecConfig = { readonly socketPath: string; readonly group: string };
export type ExecRefusal = { readonly cause: string; readonly fix: string };

const refuse = (cause: string, fix: string): Result<never, ExecRefusal> => ({
  ok: false,
  error: { cause, fix },
});

// Pure: the config from the environment. Only the socket path and the group name are settings.
export const loadExecConfig = (
  env: Readonly<Record<string, string | undefined>>,
  argv: ReadonlyArray<string>,
): Result<ExecConfig, ExecRefusal> => {
  if (argv.length > 0)
    return refuse(
      `unexpected argument "${argv[0]}"`,
      "agent-exec takes no arguments; set SCALIA_EXEC_SOCKET and SCALIA_EXEC_GROUP in the environment",
    );
  const socketPath = env.SCALIA_EXEC_SOCKET ?? EXEC_SOCKET_PATH;
  if (!socketPath.startsWith("/"))
    return refuse(
      `the exec socket "${socketPath}" is not an absolute path`,
      "set SCALIA_EXEC_SOCKET to an absolute path, or remove it to use /run/scalia/agent-exec.sock",
    );
  const group = env.SCALIA_EXEC_GROUP ?? DEFAULT_AGENT_GROUP;
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(group))
    return refuse(
      `the agent group "${group}" is not a group name`,
      "set SCALIA_EXEC_GROUP to the group of the agent-net user (scalia-agent)",
    );
  return { ok: true, value: { socketPath, group } };
};

// Pure: agent-exec is the root process, so it refuses to run as anyone else (and when the uid is unknown).
export const rootRefusal = (uid: number | undefined): ExecRefusal | undefined =>
  uid === 0
    ? undefined
    : {
        cause: `agent-exec must run as root, but it runs as uid ${uid ?? "unknown"}`,
        fix: "start it with scalia-agent-exec.service (systemd); agent-net never runs it",
      };

// Pure: the numeric id of a group, read from the text of /etc/group. Undefined when the group is not there.
export const groupIdOf = (groupFile: string, group: string): number | undefined => {
  for (const line of groupFile.split("\n")) {
    const [name, , gid] = line.split(":");
    if (name === group && gid !== undefined && /^\d+$/.test(gid)) return Number(gid);
  }
  return undefined;
};

const readGroupId = (group: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString("/etc/group").pipe(Effect.orElseSucceed(() => ""));
    return groupIdOf(text, group);
  });

const say = (level: "info" | "error", text: string) =>
  level === "error" ? Effect.logError(text) : Effect.logInfo(text);

// The process entry: the root check, the group lookup, then the socket until SIGTERM or SIGINT. Resolves with the exit code.
export const main = async (
  argv: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> => {
  const refusal = (error: ExecRefusal) =>
    hostRuntime.runPromise(say("error", `agent-exec refused: ${error.cause}. Fix: ${error.fix}`));
  const config = loadExecConfig(env, argv);
  if (!config.ok) {
    await refusal(config.error);
    await hostRuntime.dispose();
    return 2;
  }
  const root = rootRefusal(process.getuid?.());
  if (root) {
    await refusal(root);
    await hostRuntime.dispose();
    return 2;
  }
  const gid = await hostRuntime.runPromise(readGroupId(config.value.group));
  if (gid === undefined) {
    await refusal({
      cause: `the group ${config.value.group} does not exist`,
      fix: "create the agent user and its group with systemd-sysusers (packaging/agent/sysusers.d/scalia-agent.conf), or set SCALIA_EXEC_GROUP",
    });
    await hostRuntime.dispose();
    return 2;
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    await hostRuntime.runPromise(
      reapplyMesh.pipe(
        Effect.andThen(refreshDatabaseConfigs),
        Effect.andThen(
          say(
            "info",
            `agent-exec serves ${config.value.socketPath} to group ${config.value.group}`,
          ),
        ),
        Effect.andThen(serveExecSocket(config.value.socketPath, { uid: 0, gid })),
      ),
      { signal: controller.signal },
    );
    return 0;
  } catch (error) {
    if (controller.signal.aborted) {
      await hostRuntime.runPromise(say("info", "agent-exec stopped on a signal"));
      return 0;
    }
    await hostRuntime.runPromise(say("error", `agent-exec failed: ${String(error)}`));
    return 1;
  } finally {
    await hostRuntime.dispose();
  }
};

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), process.env);
