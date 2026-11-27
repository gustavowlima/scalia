import { expect, test } from "bun:test";
import { type PostgresSpec, renderPostgresUnit } from "@/exec/postgres";

const digest = `sha256:${"b".repeat(64)}`;
const base: PostgresSpec = {
  name: "db-prod-1",
  image: `registry.internal/postgres@${digest}`,
  network: "prod-data",
  ip: "10.96.0.50",
  memoryMb: 1024,
  pidsLimit: 256,
  dataVolume: "db-prod-1-data",
};

test("unit runs under runc with the trusted hardening flags", () => {
  const unit = renderPostgresUnit(base);
  for (const line of [
    "PodmanArgs=--runtime=runc",
    "UserNS=auto",
    "Privileged=false",
    "DropCapability=ALL",
    "NoNewPrivileges=true",
    "Memory=1024m",
    "PidsLimit=256",
    "IP=10.96.0.50",
    "Volume=db-prod-1-data:/var/lib/postgresql/data",
  ]) {
    expect(unit).toContain(line);
  }
  expect(unit).not.toContain("runsc");
});

test("only the capabilities Postgres needs are added back", () => {
  const unit = renderPostgresUnit(base);
  const added = unit
    .split("\n")
    .filter((line) => line.startsWith("AddCapability="))
    .map((line) => line.slice("AddCapability=".length));
  expect(added).toEqual(["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID"]);
});

test("no Docker socket or privileged mount appears in the unit", () => {
  const unit = renderPostgresUnit(base);
  expect(unit).not.toContain("docker.sock");
  expect(unit).not.toContain("podman.sock");
  expect(unit).not.toContain("Privileged=true");
});

test("tags, unpinned images and line breaks are refused", () => {
  expect(() => renderPostgresUnit({ ...base, image: "registry.internal/postgres:16" })).toThrow(
    /digest/,
  );
  expect(() => renderPostgresUnit({ ...base, name: "db\nExecStart=/bin/sh" })).toThrow();
  expect(() => renderPostgresUnit({ ...base, dataVolume: "vol\r\nVolume=/:/host" })).toThrow();
});

test("invalid names, IPs and too-small limits are refused", () => {
  expect(() => renderPostgresUnit({ ...base, name: "DB_1" })).toThrow();
  expect(() => renderPostgresUnit({ ...base, ip: "10.96.0.300" })).toThrow(/IPv4/);
  expect(() => renderPostgresUnit({ ...base, memoryMb: 8 })).toThrow();
  expect(() => renderPostgresUnit({ ...base, pidsLimit: 4 })).toThrow();
});
