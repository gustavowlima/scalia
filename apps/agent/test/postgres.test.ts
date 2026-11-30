import { expect, test } from "bun:test";
import type { DbCreateOperation } from "@scalia/contracts";
import { renderPgbackrestConfig, renderPostgresUnit } from "@/exec/postgres";

const digest = `sha256:${"b".repeat(64)}`;
const INSTANCE = "11111111-2222-4333-8444-555555555555";
const op: DbCreateOperation = {
  op: "db.create",
  instance: INSTANCE,
  image: `registry.internal/postgres@${digest}`,
  network: "prod-data",
  ip: "10.96.0.50",
  memoryMb: 1024,
  pidsLimit: 256,
  repo: {
    endpoint: "s3.example.com",
    port: 443,
    bucket: "acme-backups",
    region: "us-east-1",
    uriStyle: "path",
    path: "/acme/shop/prod/db-1",
  },
};
const unit = `scalia-db-${INSTANCE}`;

// Before T067 the unit ran under runc, carried Privileged=false and mounted the volume at /var/lib/postgresql/data. The VM run
// showed the app VM ships crun only, podman 5.7's Quadlet refuses the Privileged key (the generator drops the unit; podman is
// unprivileged by default), and the PostgreSQL 18 image keeps PGDATA under /var/lib/postgresql/18/docker.
test("unit runs under crun with the trusted hardening flags", () => {
  const text = renderPostgresUnit(op);
  for (const line of [
    "PodmanArgs=--runtime=crun",
    "UserNS=auto:size=65536",
    "DropCapability=ALL",
    "MemoryMax=1024M",
    "PidsLimit=256",
    "IP=10.96.0.50",
    `ContainerName=${unit}`,
    `Volume=${unit}:/var/lib/postgresql:idmap`,
  ]) {
    expect(text).toContain(line);
  }
  expect(text).not.toContain("runsc");
});

// Bug database-nnp-apparmor: with no_new_privs the container runs under the stacked AppArmor label containers-default//&crun,
// whose profile denies the signals between Postgres processes, and Postgres never starts on an AppArmor host (Ubuntu 24.04).
test("the database unit does not set NoNewPrivileges, which hangs Postgres under AppArmor", () => {
  expect(renderPostgresUnit(op)).not.toContain("NoNewPrivileges");
});

test("the secrets come from the unit's directory, read-only, and the WAL is archived by pgBackRest", () => {
  const text = renderPostgresUnit(op);
  expect(text).toContain(`Volume=/run/scalia/secrets/${unit}:/run/secrets:ro,U`);
  expect(text).toContain("Environment=POSTGRES_PASSWORD_FILE=/run/secrets/POSTGRES_PASSWORD");
  expect(text).toContain('"archive_command=pgbackrest --stanza=main archive-push %%p"');
});

test("only the capabilities Postgres needs are added back", () => {
  const added = renderPostgresUnit(op)
    .split("\n")
    .filter((line) => line.startsWith("AddCapability="))
    .map((line) => line.slice("AddCapability=".length));
  expect(added).toEqual(["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID"]);
});

test("no Docker socket or privileged mount appears in the unit", () => {
  const text = renderPostgresUnit(op);
  expect(text).not.toContain("docker.sock");
  expect(text).not.toContain("podman.sock");
  expect(text).not.toContain("Privileged=true");
});

test("tags, unpinned images, line breaks, invalid IPs and too-small limits are refused", () => {
  expect(() => renderPostgresUnit({ ...op, image: "registry.internal/postgres:16" })).toThrow(
    /digest/,
  );
  expect(() => renderPostgresUnit({ ...op, network: "net\nExecStart=/bin/sh" })).toThrow();
  expect(() => renderPostgresUnit({ ...op, ip: "10.96.0.300" })).toThrow(/IPv4/);
  expect(() => renderPostgresUnit({ ...op, memoryMb: 8 })).toThrow();
  expect(() => renderPostgresUnit({ ...op, pidsLimit: 4 })).toThrow();
});

// Bug (assessed 2026-11-28, sc004 run): Quadlet's Memory key is refused by podman 4.9.3, so the generator drops the unit. The
// memory limit is a systemd cgroup limit in the service section, as the replica unit's is.
test("the memory limit of the database is a systemd MemoryMax in the service section, not a Quadlet Memory key", () => {
  const text = renderPostgresUnit(op);
  expect(text).toContain("[Service]\nRestart=always\nMemoryMax=1024M\n");
  expect(text).not.toMatch(/^Memory=/m);
});

test("the pgBackRest config holds the repo, the client-side cipher and no secret", () => {
  // Invariant: the fixture names a repo.
  const conf = renderPgbackrestConfig(op.repo as NonNullable<typeof op.repo>);
  for (const line of [
    "repo1-type=s3",
    "repo1-s3-bucket=acme-backups",
    "repo1-s3-endpoint=s3.example.com",
    "repo1-storage-port=443",
    "repo1-path=/acme/shop/prod/db-1",
    "repo1-cipher-type=aes-256-cbc",
    "pg1-path=/var/lib/postgresql/18/docker",
  ])
    expect(conf).toContain(line);
  expect(conf).not.toMatch(/repo1-s3-key|cipher-pass/);
});

// Bug database-restart-userns: UserNS=auto gives each start the first free uid range, and the data volume kept the ownership of
// the range of the first start. A database stopped while another container took that range could not start again (Permission
// denied on its data). An idmapped volume stores the files as the container sees them, so any range opens them.
test("the data volume is idmapped, so a start under another uid range still owns the data", () => {
  expect(renderPostgresUnit(op)).toContain(`Volume=${unit}:/var/lib/postgresql:idmap`);
});

// A preview database with no backup repo: no archiving and no pgBackRest config mount.
test("a database without backups runs the image's command and mounts no pgBackRest config", () => {
  const text = renderPostgresUnit({ ...op, backups: false });
  expect(text).not.toContain("archive_command");
  expect(text).not.toContain("pgbackrest.conf");
  expect(text).toContain(`Volume=${unit}:/var/lib/postgresql:idmap`);
});
