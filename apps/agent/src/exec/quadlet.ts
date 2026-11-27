import { Schema } from "effect";
// Quadlet unit for one replica (ADR-004, ADR-020). Values are validated, never shell-escaped:
// a value that could break out of its line is refused instead.

import { SecretName } from "@scalia/domain";

export type ReplicaSpec = {
  readonly name: string;
  readonly image: string;
  readonly ip: string;
  readonly network: string;
  readonly memoryMb: number;
  readonly pidsLimit: number;
  readonly env: Readonly<Record<string, string>>;
  // Non-root UID inside the container. Under gVisor UserNS=auto is not applied (spike.md),
  // so root in the container would be root on the host.
  readonly uid: number;
  // Process the container runs. Without it the image default runs, and a one-shot default exits 0
  // and restart-loops (spike, specs/001-foundation-mvp/spike.md).
  readonly command: readonly string[];
};

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NO_LINE_BREAKS = /[\r\n\0]/;
// Full reference pinned by digest: repository@sha256:<64 hex>. Tags are refused.
const PINNED_IMAGE = /^[a-z0-9][a-z0-9._/:-]*@sha256:[a-f0-9]{64}$/;

export const renderReplicaUnit = (spec: ReplicaSpec): string => {
  if (!NAME.test(spec.name)) throw new Error(`invalid replica name "${spec.name}"`);
  if (!PINNED_IMAGE.test(spec.image))
    throw new Error("image must be pinned by digest (sha256:...), tags are refused");
  for (const [key, value] of Object.entries(spec.env)) {
    if (!Schema.is(SecretName)(key)) throw new Error(`invalid env name "${key}"`);
    if (NO_LINE_BREAKS.test(value)) throw new Error(`env value for ${key} contains a line break`);
  }
  if (spec.command.length === 0) throw new Error("command must have at least one argument");
  for (const arg of spec.command)
    if (NO_LINE_BREAKS.test(arg)) throw new Error("command argument contains a line break");
  if (!Number.isSafeInteger(spec.uid) || spec.uid < 1)
    throw new Error("uid must be a non-root integer (1 or more)");
  if (spec.memoryMb < 16) throw new Error("memory limit is too small to run anything");
  // Measured: the gVisor sentry does not start with fewer than 256 tasks in its cgroup (32 and 64 failed).
  if (spec.pidsLimit < 256)
    throw new Error("the task limit must be at least 256: the gVisor sentry needs that many tasks");
  const env = Object.entries(spec.env).map(([key, value]) => `Environment=${key}=${value}`);
  return [
    "[Unit]",
    `Description=Scalia replica ${spec.name}`,
    "",
    "[Container]",
    `Image=${spec.image}`,
    `ContainerName=${spec.name}`,
    `Exec=${spec.command.map((arg) => JSON.stringify(arg)).join(" ")}`,
    `Network=${spec.network}`,
    `IP=${spec.ip}`,
    "UserNS=auto",
    `User=${spec.uid}`,
    "PodmanArgs=--runtime=runsc",
    "DropCapability=ALL",
    "NoNewPrivileges=true",
    "ReadOnly=true",
    "Tmpfs=/tmp",
    `Memory=${spec.memoryMb}m`,
    ...env,
    "",
    "[Service]",
    "Restart=always",
    // The task limit is set on the unit's cgroup, not by podman: with runsc, podman --pids-limit failed to start
    // the sandbox intermittently, while the cgroup limit holds. gVisor needs more than 32 tasks for its own sentry.
    `TasksMax=${spec.pidsLimit}`,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
};
