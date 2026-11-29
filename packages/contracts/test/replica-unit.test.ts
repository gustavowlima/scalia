import { expect, test } from "bun:test";
import {
  execFlagProblems,
  type ReplicaSpec,
  renderReplicaUnit,
  unitKeyProblems,
} from "@/replica-unit";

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
    "UserNS=auto:size=65536",
    "DropCapability=ALL",
    "NoNewPrivileges=true",
    "ReadOnly=true",
    "MemoryMax=256M",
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

// The unit the renderer writes for the base spec, with its secrets mount when the test gives one.
const rendered = (extra: Partial<ReplicaSpec> = {}) => renderReplicaUnit({ ...base, ...extra });

test("the unit the renderer writes passes the unit check, with and without its secrets mount", () => {
  expect(unitKeyProblems(rendered())).toEqual([]);
  expect(unitKeyProblems(rendered({ secretsDir: "/run/scalia/secrets/api-1" }))).toEqual([]);
});

test("a value the key's rule refuses is refused by name, and the unit is not allowed", () => {
  const unit = rendered();
  const cases: ReadonlyArray<readonly [string, string, RegExp]> = [
    [
      "User=0 (root in the container)",
      unit.replace("User=10000", "User=0"),
      /User=0 \(needs a non-zero UID\)/,
    ],
    ["User with a leading zero", unit.replace("User=10000", "User=01"), /User=01 \(needs/],
    [
      "UserNS=host",
      unit.replace("UserNS=auto:size=65536", "UserNS=host"),
      /UserNS=host \(needs UserNS=auto:size=65536\)/,
    ],
    [
      "Network=host",
      unit.replace("Network=prod-app", "Network=host"),
      /Network=host \(needs a network name/,
    ],
    [
      "Network=container:<id>",
      unit.replace("Network=prod-app", "Network=container:other"),
      /Network=container:other/,
    ],
    [
      "Network=ns:<path>",
      unit.replace("Network=prod-app", "Network=ns:/proc/1/ns/net"),
      /Network=ns:/,
    ],
    [
      "ReadOnly=false",
      unit.replace("ReadOnly=true", "ReadOnly=false"),
      /ReadOnly=false \(needs true\)/,
    ],
    [
      "NoNewPrivileges=false",
      unit.replace("NoNewPrivileges=true", "NoNewPrivileges=false"),
      /NoNewPrivileges=false/,
    ],
    [
      "PodmanArgs with another runtime",
      unit.replace("PodmanArgs=--runtime=runsc", "PodmanArgs=--runtime=runc"),
      /PodmanArgs=--runtime=runc/,
    ],
    [
      "a Volume of the state directory, read-write",
      unit.replace("[Container]\n", "[Container]\nVolume=/var/lib/scalia-exec:/loot:rw\n"),
      /Volume=\/var\/lib\/scalia-exec:\/loot:rw \(needs/,
    ],
    [
      "a secrets Volume from /etc, read-only",
      unit.replace("[Container]\n", "[Container]\nVolume=/etc:/run/secrets:ro,Z\n"),
      /Volume=\/etc:\/run\/secrets:ro,Z \(needs/,
    ],
    [
      "a secrets Volume from the state directory",
      unit.replace("[Container]\n", "[Container]\nVolume=/var/lib/scalia-exec:/run/secrets:ro\n"),
      /Volume=\/var\/lib\/scalia-exec:\/run\/secrets:ro \(needs/,
    ],
    [
      "a secrets Volume from the sealed directory",
      unit.replace(
        "[Container]\n",
        "[Container]\nVolume=/var/lib/scalia-exec/sealed:/run/secrets:ro,Z\n",
      ),
      /Volume=\/var\/lib\/scalia-exec\/sealed:\/run\/secrets:ro,Z \(needs/,
    ],
    [
      "a secrets Volume under the root but outside a unit's own directory",
      unit.replace(
        "[Container]\n",
        "[Container]\nVolume=/run/scalia/secrets/a/b:/run/secrets:ro,Z\n",
      ),
      /Volume=\/run\/scalia\/secrets\/a\/b:/,
    ],
    [
      "no DropCapability line",
      unit.replace("DropCapability=ALL\n", ""),
      /DropCapability missing from \[Container\]/,
    ],
    [
      "DropCapability that keeps a capability",
      unit.replace("DropCapability=ALL", "DropCapability=NET_ADMIN"),
      /DropCapability=NET_ADMIN \(needs ALL\)/,
    ],
    [
      "a description that is not a replica's",
      unit.replace("Description=Scalia replica api-1", "Description=nginx"),
      /Description=nginx \(needs a description that starts with "Scalia replica "\)/,
    ],
    [
      "no Description line",
      unit.replace("Description=Scalia replica api-1\n", ""),
      /Description missing from \[Unit\]/,
    ],
    [
      "a secrets Volume with a dot segment",
      unit.replace("[Container]\n", "[Container]\nVolume=/run/scalia/../etc:/run/secrets:ro\n"),
      /Volume=\/run\/scalia\/\.\.\/etc/,
    ],
    [
      "a second Volume",
      rendered({ secretsDir: "/run/scalia/secrets/api-1" }).replace(
        "[Container]\n",
        "[Container]\nVolume=/run/scalia/secrets/other:/run/secrets:ro,Z\n",
      ),
      /2 Volume lines/,
    ],
    ["no User line", unit.replace("User=10000\n", ""), /User missing from \[Container\]/],
    [
      "no UserNS line",
      unit.replace("UserNS=auto:size=65536\n", ""),
      /UserNS missing from \[Container\]/,
    ],
  ];
  for (const [name, text, problem] of cases) {
    const problems = unitKeyProblems(text);
    expect(problems.length, name).toBeGreaterThan(0);
    expect(problems.join(" | "), name).toMatch(problem);
  }
});

test("execFlagProblems allows the flags of the replica's own keys and names each flag its keys do not allow", () => {
  const own = [
    "--network=prod-app",
    "--ip=10.96.0.34",
    "--userns=auto",
    "--user=10000",
    "--runtime=runsc",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--name=web-1",
    "--cidfile=/run/web-1.cid",
    "--volume=/run/scalia/secrets/api-1:/run/secrets:ro,Z",
    "sleep",
    "86400",
  ];
  expect(execFlagProblems(own)).toEqual([]);
  expect(execFlagProblems(["--network", "host"])).toEqual(["--network=host"]);
  expect(execFlagProblems(["--network=host"])).toEqual(["--network=host"]);
  expect(execFlagProblems(["--network=container:other"])).toEqual(["--network=container:other"]);
  expect(execFlagProblems(["--userns=host"])).toEqual(["--userns=host"]);
  expect(execFlagProblems(["--user=0"])).toEqual(["--user=0"]);
  expect(execFlagProblems(["-u", "0"])).toEqual(["-u 0"]);
  expect(execFlagProblems(["-v", "/var/lib/scalia-exec:/loot:rw"])).toEqual([
    "-v /var/lib/scalia-exec:/loot:rw",
  ]);
  expect(execFlagProblems(["-dv/var/lib/scalia-exec:/loot"])).toEqual([
    "-dv/var/lib/scalia-exec:/loot (a short flag that carries a volume or a user)",
  ]);
  expect(execFlagProblems(["--privileged"])).toEqual(["--privileged"]);
  expect(execFlagProblems(["--cap-add=SYS_ADMIN"])).toEqual(["--cap-add"]);
  expect(execFlagProblems(["--security-opt=label=disable"])).toEqual([
    "--security-opt=label=disable",
  ]);
  expect(execFlagProblems(["--runtime=runc"])).toEqual(["--runtime=runc"]);
  // The three host sources that a secrets mount may not come from, in each form: the = form, the spaced form and the short form.
  const refusedSources = [
    "/etc:/run/secrets:ro,Z",
    "/var/lib/scalia-exec:/run/secrets:ro",
    "/var/lib/scalia-exec/sealed:/run/secrets:ro,Z",
  ];
  for (const mount of refusedSources) {
    expect(execFlagProblems([`--volume=${mount}`])).toEqual([`--volume=${mount}`]);
    expect(execFlagProblems(["--volume", mount])).toEqual([`--volume=${mount}`]);
    expect(execFlagProblems(["-v", mount])).toEqual([`-v ${mount}`]);
  }
  expect(execFlagProblems(["--volume=/run/scalia/secrets/api-1:/run/secrets:ro,Z"])).toEqual([]);
});

// Bug (assessed 2026-11-28, sc004 run): Quadlet's Memory key is refused by podman 4.9.3 (the Ubuntu 24.04 VM), so the generator
// drops every replica unit on the host ("unsupported key 'Memory'"). The memory limit is a systemd cgroup limit in the service
// section, as the task limit already is, so it holds on every podman version.
test("the memory limit is a systemd MemoryMax in the service section, not a Quadlet Memory key", () => {
  const unit = renderReplicaUnit(base);
  expect(unit).toContain("[Service]\nRestart=always\nTasksMax=256\nMemoryMax=256M\n");
  expect(unit).not.toMatch(/^Memory=/m);
});

// Bug secrets-unreadable-userns: the replica runs as a non-root UID under UserNS=auto, so its UID inside maps to a shifted
// host UID, and the secret files the agent gives to that UID on the host were foreign inside ("Permission denied" on
// /run/secrets). An idmapped mount shows the host owner as the same UID inside; it works under runsc (checked on OrbStack).
test("a replica's secrets mount is idmapped, so its non-root user reads its own secret files", () => {
  const text = rendered({ secretsDir: "/run/scalia/secrets/api-1" });
  expect(text).toContain("Volume=/run/scalia/secrets/api-1:/run/secrets:ro,Z,idmap\n");
  expect(unitKeyProblems(text)).toEqual([]);
});

// Bug podman4-userns-systemd: Podman 4.9 sized UserNS=auto itself under systemd and refused every replica (size 67278 over the
// auto maximum 65536). The unit names the size, and the loaded command's --userns carries it.
test("a replica unit names its user namespace size, and the generated --userns flag with it is allowed", () => {
  expect(rendered().split("\n")).toContain("UserNS=auto:size=65536");
  expect(execFlagProblems(["--userns=auto:size=65536"])).toEqual([]);
});
