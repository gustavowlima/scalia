import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { asResult, onHost, runCommand, runOperation } from "@/exec/agent-exec";

// A managed database as the agent creates it (T067): db.create through agent-exec, then db.backupCheck. It runs inside the
// OrbStack VM (scalia-spike), as root, with SCALIA_VM_TESTS=1 and these from the VM's test setup:
//   SCALIA_DB_TEST_IMAGE  the Scalia Postgres image by digest (images/postgres, plus the local S3 CA in its trust store)
//   SCALIA_DB_TEST_S3     <ip>:<port> of an S3 store with TLS and the bucket scalia-backups (SeaweedFS on scalia-pgtest)
//   SCALIA_DB_TEST_KEY, SCALIA_DB_TEST_SECRET  its credential
// The secrets are written to the unit's directory as secrets.deliver leaves them (delivery itself has its own tests).
const enabled = process.env.SCALIA_VM_TESTS === "1";
const instance = crypto.randomUUID();
const unit = `scalia-db-${instance}`;
// Any small image the VM holds: it only takes a uid range while the database is stopped.
const SQUATTER = "docker.io/library/alpine:3.20";
const [endpoint = "", port = "443"] = (process.env.SCALIA_DB_TEST_S3 ?? "").split(":");

afterAll(async () => {
  if (!enabled) return;
  for (const args of [
    ["systemctl", "stop", `${unit}.service`],
    ["rm", "-f", `/etc/containers/systemd/${unit}.container`],
    ["systemctl", "daemon-reload"],
    ["podman", "volume", "rm", "-f", unit],
    ["rm", "-rf", `/run/scalia/secrets/${unit}`, `/var/lib/scalia-exec/databases/${instance}`],
  ])
    await onHost(runCommand(args));
});

test.skipIf(!enabled)(
  "db.create runs the instance, archives its WAL to the encrypted repo and takes the first full backup",
  async () => {
    const dir = `/run/scalia/secrets/${unit}`;
    mkdirSync(dir, { recursive: true });
    const secrets: Record<string, string> = {
      POSTGRES_PASSWORD: crypto.randomUUID(),
      PGBACKREST_REPO1_S3_KEY: process.env.SCALIA_DB_TEST_KEY ?? "",
      PGBACKREST_REPO1_S3_KEY_SECRET: process.env.SCALIA_DB_TEST_SECRET ?? "",
      PGBACKREST_REPO1_CIPHER_PASS: crypto.randomUUID(),
    };
    for (const [name, value] of Object.entries(secrets))
      writeFileSync(`${dir}/${name}`, value, { mode: 0o400 });

    const created = await onHost(
      asResult(
        runOperation({
          op: "db.create",
          instance,
          image: process.env.SCALIA_DB_TEST_IMAGE ?? "",
          network: "scalia-pgtest",
          ip: "10.89.50.11",
          memoryMb: 512,
          pidsLimit: 256,
          repo: {
            endpoint,
            port: Number(port),
            bucket: "scalia-backups",
            region: "us-east-1",
            uriStyle: "path",
            path: `/test-org/test-project/test-env/${instance}`,
          },
        }),
      ),
    );
    expect(created).toEqual({ ok: true, value: "db.create" });

    const checked = await onHost(asResult(runOperation({ op: "db.backupCheck", instance })));
    expect(checked).toEqual({ ok: true, value: "db.backupCheck" });

    // The repo holds one full backup, and the backup info is unreadable without the cipher pass (client-side encryption).
    const info = await onHost(
      runCommand([
        "podman",
        "exec",
        unit,
        "scalia-pg",
        "gosu",
        "postgres",
        "pgbackrest",
        "--stanza=main",
        "--output=json",
        "info",
      ]),
    );
    expect(JSON.parse(info.output)[0].backup).toHaveLength(1);

    // Bug database-restart-userns: stopped, its uid range taken by another container, the database starts again on its data.
    const run = (args: ReadonlyArray<string>) => onHost(runCommand([...args]));
    await run([
      "podman",
      "exec",
      unit,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-c",
      "create table kept (x int)",
    ]);
    await run(["systemctl", "stop", `${unit}.service`]);
    await run([
      "podman",
      "run",
      "-d",
      "--name",
      `${unit}-squatter`,
      "--userns=auto",
      SQUATTER,
      "sleep",
      "300",
    ]);
    try {
      await run(["systemctl", "start", `${unit}.service`]);
      let ready = -1;
      for (let attempt = 0; attempt < 30 && ready !== 0; attempt++) {
        await Bun.sleep(2000);
        ready = (
          await run(["podman", "exec", unit, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"])
        ).exitCode;
      }
      const kept = await run([
        "podman",
        "exec",
        unit,
        "psql",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-Atc",
        "select count(*) from kept",
      ]);
      expect(kept.output.trim()).toBe("0");
    } finally {
      await run(["podman", "rm", "-f", "-t", "0", `${unit}-squatter`]);
    }
  },
  300_000,
);

// A preview database with no backup repo: db.create needs only the password and the instance answers, with no archiving.
const preview = crypto.randomUUID();
const previewUnit = `scalia-db-${preview}`;

afterAll(async () => {
  if (!enabled) return;
  for (const args of [
    ["systemctl", "stop", `${previewUnit}.service`],
    ["rm", "-f", `/etc/containers/systemd/${previewUnit}.container`],
    ["systemctl", "daemon-reload"],
    ["podman", "volume", "rm", "-f", previewUnit],
    ["rm", "-rf", `/run/scalia/secrets/${previewUnit}`],
  ])
    await onHost(runCommand(args));
});

test.skipIf(!enabled)(
  "a preview db.create with no repo runs the instance with only its password",
  async () => {
    const dir = `/run/scalia/secrets/${previewUnit}`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/POSTGRES_PASSWORD`, crypto.randomUUID(), { mode: 0o400 });
    const created = await onHost(
      asResult(
        runOperation({
          op: "db.create",
          instance: preview,
          image: process.env.SCALIA_DB_TEST_IMAGE ?? "",
          network: "scalia-pgtest",
          ip: "10.89.50.14",
          memoryMb: 512,
          pidsLimit: 256,
        }),
      ),
    );
    expect(created).toEqual({ ok: true, value: "db.create" });
    const archive = await onHost(
      runCommand([
        "podman",
        "exec",
        previewUnit,
        "psql",
        "-U",
        "postgres",
        "-Atc",
        "show archive_mode",
      ]),
    );
    expect(archive.output.trim()).toBe("off");
  },
  300_000,
);
