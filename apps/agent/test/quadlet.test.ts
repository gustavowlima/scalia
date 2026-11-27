import { expect, test } from "bun:test";
import { renderReplicaUnit } from "@/exec/quadlet";

const digest = `sha256:${"a".repeat(64)}`;
const base = {
  name: "api-1",
  image: `registry.internal/app@${digest}`,
  ip: "10.96.0.34",
  network: "prod-app",
  memoryMb: 256,
  pidsLimit: 256,
  uid: 10000,
  command: ["sleep", "86400"],
  env: { DATABASE_URL: "x" },
};

test("unit runs under gVisor with hardening flags", () => {
  const unit = renderReplicaUnit(base);
  for (const line of [
    "PodmanArgs=--runtime=runsc",
    "UserNS=auto",
    "DropCapability=ALL",
    "NoNewPrivileges=true",
    "ReadOnly=true",
    "Memory=256m",
    "IP=10.96.0.34",
  ]) {
    expect(unit).toContain(line);
  }
});

test("tags and line breaks are refused", () => {
  expect(() => renderReplicaUnit({ ...base, image: "registry.internal/app:latest" })).toThrow();
  expect(() =>
    renderReplicaUnit({ ...base, env: { DATABASE_URL: "x\nExecStart=/bin/sh" } }),
  ).toThrow();
});

test("the unit runs the declared command, and refuses an empty or multiline command", () => {
  expect(renderReplicaUnit(base)).toContain('Exec="sleep" "86400"');
  expect(() => renderReplicaUnit({ ...base, command: [] })).toThrow();
  expect(() => renderReplicaUnit({ ...base, command: ["sh", "-c", "a\nb"] })).toThrow();
});

test("the task limit is a systemd TasksMax in the service section, and a limit below the sentry's need is refused", () => {
  const unit = renderReplicaUnit({ ...base, pidsLimit: 512 });
  expect(unit).toContain("[Service]\nRestart=always\nTasksMax=512\n");
  expect(unit).not.toContain("PidsLimit=");
  expect(() => renderReplicaUnit({ ...base, pidsLimit: 64 })).toThrow("at least 256");
});
