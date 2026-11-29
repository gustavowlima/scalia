import type { AgentOperation } from "@scalia/contracts";
import type { Plan } from "@/exec/plan";

// Point-in-time restore (T068, T071). A restored instance is a data directory under PITR_ROOT, run as the postgres
// user. Every argv here is built from validated fields only (see the operation schemas in @scalia/contracts).

type PitrOperation = Extract<AgentOperation, { readonly op: `pitr.${string}` }>;

// ponytail: PostgreSQL 18 paths are fixed; a second major version needs the version in the operation.
const PG_BIN = "/usr/lib/postgresql/18/bin";
const AS_POSTGRES = ["runuser", "-u", "postgres", "--"];
// Under agent-exec's own state, not /var/lib/scalia (owned by agent-net).
const PITR_ROOT = "/var/lib/scalia-exec/restores";
const WAIT = ["-w", "-t", "60"];

const instanceDir = (instance: string): string => `${PITR_ROOT}/${instance}`;
const socketDir = (instance: string): string => `/run/scalia/pg-${instance}`;

// Creates a directory owned by the postgres user. install -d is idempotent.
const postgresDir = (path: string, mode: string): string[] => [
  "install",
  "-d",
  "-o",
  "postgres",
  "-g",
  "postgres",
  "-m",
  mode,
  path,
];

// pg_ctl acts on the data directory of an instance; the args are the action and its flags.
const pgCtl = (dir: string, args: ReadonlyArray<string>): string[] => [
  ...AS_POSTGRES,
  `${PG_BIN}/pg_ctl`,
  "-D",
  dir,
  ...args,
];

// One statement on a restored instance, over its unix socket as the postgres user (peer).
const psql = (instance: string, port: number, sql: string): string[] => [
  ...AS_POSTGRES,
  `${PG_BIN}/psql`,
  "-h",
  socketDir(instance),
  "-p",
  String(port),
  "-U",
  "postgres",
  "-d",
  "postgres",
  "-X",
  "-v",
  "ON_ERROR_STOP=1",
  "-Atc",
  sql,
];

// The restored server listens only on its unix socket and on the given port (no TCP listener), so a restored copy
// never answers the network. hot_standby off: the server refuses connections until it is promoted, so a start that
// waits for readiness returns after promotion.
const instanceConf = (instance: string, port: number): string =>
  `port = ${port}\nlisten_addresses = ''\nunix_socket_directories = '${socketDir(instance)}'\narchive_mode = off\nhot_standby = off\n`;

export const planPitr = (op: PitrOperation): Plan => {
  switch (op.op) {
    case "pitr.restore":
      // pgBackRest creates the instance directory itself, empty, and fills it. The root for all instances is made here.
      return {
        files: [],
        commands: [
          postgresDir(PITR_ROOT, "700"),
          [
            ...AS_POSTGRES,
            "pgbackrest",
            `--stanza=${op.stanza}`,
            `--pg1-path=${instanceDir(op.instance)}`,
            "--type=time",
            `--target=${op.pointInTime.replace("T", " ").replace("Z", "+00")}`,
            "--target-action=promote",
            "restore",
          ],
        ],
      };
    case "pitr.start": {
      const dir = instanceDir(op.instance);
      return {
        files: [
          { path: `${dir}/postgresql.conf`, contents: instanceConf(op.instance, op.port) },
          {
            path: `${dir}/pg_hba.conf`,
            contents: "local all postgres peer\nlocal all all reject\n",
          },
        ],
        commands: [
          postgresDir(socketDir(op.instance), "755"),
          pgCtl(dir, ["-l", `${dir}/server.log`, ...WAIT, "start"]),
        ],
      };
    }
    case "pitr.check":
      // Passes only when the server answers on its socket and is out of recovery: a promoted instance.
      return {
        files: [],
        commands: [psql(op.instance, op.port, "select 1/(1 - pg_is_in_recovery()::int)")],
      };
    case "pitr.stop":
      return {
        files: [],
        commands: [pgCtl(instanceDir(op.instance), ["-m", "fast", ...WAIT, "stop"])],
      };
    case "pitr.discard":
      // Removes only the directories of this instance. The driver stops the server before it discards.
      return {
        files: [],
        commands: [
          ["rm", "-rf", instanceDir(op.instance)],
          ["rm", "-rf", socketDir(op.instance)],
        ],
      };
  }
};
