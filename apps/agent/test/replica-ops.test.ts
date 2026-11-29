import { expect, test } from "bun:test";
import {
  AgentOperation,
  EDGE_CERT_DIR,
  OPERATION_NAMES,
  renderReplicaUnit,
} from "@scalia/contracts";
import { Effect, ManagedRuntime, Schema } from "effect";
import { decodeRequest, handleLine } from "@/exec/agent-exec";
import { STATE_VOLUME_FILE, TPM_KEY_FILE, VAULT_RECORD_FILE } from "@/exec/luks";
import { TRUST_DIR } from "@/exec/replica-ops";
import { imageOfUnit, QUADLET_DIR } from "@/exec/replicas";
import { SEALED_DIR } from "@/exec/seal";
import { IDENTITY_PATH, STATE_DIRS, VAULT_MARKER_PATH } from "@/exec/state-disk";
import { AGENT_STATE_DIR, VAULT_MARKER_FILE } from "@/state-dir";
import { fakeHost } from "./support/fake-host";

const digest = `sha256:${"b".repeat(64)}`;
const reference = `registry.internal/app@${digest}`;
const otherReference = `registry.internal/app@sha256:${"c".repeat(64)}`;
const PEM = "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n";
const CERT = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n";
const replicaStart = {
  op: "replica.start",
  replicaId: "web-1",
  imageDigest: digest,
  desiredVersion: 3,
} as const;
const replicaStop = { op: "replica.stop", replicaId: "web-1" } as const;
const diskWipe = { op: "disk.wipe", confirm: "erase-state-disk" } as const;
const UNIT_FILE = `${QUADLET_DIR}/web-1.container`;
// The unit the renderer writes for web-1 with this image: every key a replica unit must carry is present and accepted.
const renderedUnit = (image: string) =>
  renderReplicaUnit({
    name: "web-1",
    image,
    ip: "10.96.0.34",
    network: "prod-app",
    memoryMb: 256,
    pidsLimit: 256,
    uid: 10000,
    command: ["sleep", "86400"],
    env: {},
  });
// What `systemctl show -p ExecStart,DropInPaths` prints for web-1 when systemd started this command.
const shownFor = (image: string) =>
  `ExecStart={ path=/usr/bin/podman ; argv[]=/usr/bin/podman run --name=web-1 ${image} sleep 86400 ; ignore_errors=no ; pid=42 ; code=(null) ; status=0/0 }\nDropInPaths=\n`;
// A service of this VM that is active and is not a replica: it must never count as one.
const AGENT_SERVICE = "scalia-agent-exec.service loaded active running Scalia agent-exec";

type Scenario = {
  // Replicas whose units are active on the host.
  readonly running?: ReadonlyArray<string>;
  // The output of `podman images --digests`: the references the store holds.
  readonly stored?: string;
  // The image the installed web-1 unit runs; undefined when no unit is installed.
  readonly unit?: string;
  // The whole text of the installed web-1 unit, when a test needs a unit that `unit` cannot express.
  readonly unitText?: string;
  // The image systemd's generated unit runs (`systemctl cat`); undefined: the installed unit's own image.
  readonly loaded?: string;
  // The exact text `systemctl cat` prints, one entry per call, the last one repeating: a test sets the loaded unit itself
  // (a drop-in, a continuation, a second read that differs). Overrides `loaded`.
  readonly loadedTexts?: ReadonlyArray<string>;
  // The systemd state of web-1 as `systemctl is-active` prints it: active, activating, failed, ... Undefined: active when
  // the unit runs, inactive otherwise.
  readonly state?: string;
  // The state of web-1 once it has been started: a unit that restarts or fails right after its start (a crash loop).
  readonly afterStart?: string;
  // Holds the first `systemctl is-active` until the promise resolves, so a request that arrives meanwhile must wait.
  readonly gate?: Promise<void>;
  // The exit code of `systemctl stop`; undefined: 0.
  readonly stopExit?: number;
  // The exit code of `systemctl daemon-reload`; undefined: 0.
  readonly reload?: number;
  // Whether an organization key is staged in the trust directory.
  readonly trusted?: boolean;
  // The exit code of cosign verify (0 verifies). 1 with no output is cosign's "no matching signatures".
  readonly cosign?: number;
  // The output cosign prints, when a test needs one other than the default for its exit code.
  readonly cosignOutput?: string;
  // "live": openssl says the certificate has not expired; "expired": it has; "unparseable": openssl cannot read it;
  // undefined: no certificate on the VM.
  readonly certificate?: "live" | "expired" | "unparseable";
  // The systemd state of replica units that have no installed file (active, with no unit file on the host).
  readonly orphans?: ReadonlyArray<string>;
  // The output of `systemctl show -p ExecStart,DropInPaths` after the start; undefined: the command systemd loaded.
  readonly shown?: string;
  // The output of `systemctl show` for the Exec keys, one entry per call, the last one repeating: a test sets the read before
  // the start and the read after it. Overrides `shown` for the calls it has entries for.
  readonly shownTexts?: ReadonlyArray<string>;
  // The description of the replica units that have no installed file (orphans); undefined: the replica's own description.
  readonly orphanDescription?: string;
  // A drop-in directory exists for web-1 (systemd would read a drop-in when it reloads).
  readonly dropIns?: boolean;
  // The identity file exists but cannot be checked (an I/O error, not an absent file).
  readonly identityUnreadable?: boolean;
  // The LUKS state volume is open and has its files, and the VM holds sealed keys.
  readonly luks?: boolean;
  // cryptsetup luksErase fails (exit 1) when true.
  readonly eraseFails?: boolean;
  // Paths whose writes fail: the wiped marks, for the refusal that writes nothing.
  readonly unwritable?: ReadonlyArray<string>;
  // Other replica units installed on the host, by name: their whole text. List them in `running` for them to run.
  readonly otherUnits?: Readonly<Record<string, string>>;
};

// A host that answers each command the way the real one would: podman lists the store, systemctl reports the units,
// cosign and openssl exit as the scenario says. Nothing runs.
const hostFor = (scenario: Scenario) => {
  const running = new Set(scenario.running ?? []);
  // A running web-1 has a unit: the listing reads the installed units, so the fixture installs one for it.
  const unit = scenario.unit ?? (running.has("web-1") ? reference : undefined);
  // What systemd runs: the image of the generated unit, which is the installed unit's unless the test says otherwise.
  const loaded = scenario.loaded ?? unit ?? reference;
  // Replica units active with no installed file: a unit whose file was removed keeps running until systemd reloads.
  const orphans = scenario.orphans ?? [];
  for (const name of orphans) running.add(name);
  // The state of each unit: web-1's is the scenario's when it sets one, otherwise running names are active.
  let startedWeb1 = false;
  const stateOf = (name: string): string =>
    name === "web-1" && startedWeb1
      ? (scenario.afterStart ?? "active")
      : name === "web-1" && scenario.state !== undefined
        ? scenario.state
        : running.has(name)
          ? "active"
          : "inactive";
  // The units systemd reports active: a replica (generated from a Quadlet file, so its fragment is generator output) or another
  // service of the VM (a packaged unit, which is never a replica).
  const active = [...running, ...(scenario.state === undefined ? [] : ["web-1"])].filter((name) =>
    ["active", "activating"].includes(stateOf(name)),
  );
  // The text of the next `systemctl show` of the Exec keys: the scenario's list in order, the last entry for every later call.
  let showCalls = 0;
  const shownText = (): string => {
    const texts = scenario.shownTexts ?? [];
    const text = texts[Math.min(showCalls, texts.length - 1)];
    showCalls += 1;
    return text ?? scenario.shown ?? shownFor(loaded);
  };
  // The text of the next `systemctl cat`: the scenario's list in order, the last entry for every later call.
  let catCalls = 0;
  const catText = (name: string | undefined): string => {
    const texts = scenario.loadedTexts ?? [];
    const text = texts[Math.min(catCalls, texts.length - 1)];
    catCalls += 1;
    return (
      text ??
      `# /run/systemd/generator/${name}\nExecStart=/usr/bin/podman run --name=web-1 ${loaded} sleep 86400`
    );
  };
  let gatePending = scenario.gate !== undefined;
  const host = fakeHost(
    (args) => {
      if (args[0] === "systemctl" && args[1] === "start" && args[2] === "web-1.service")
        startedWeb1 = true;
      if (args[0] === "podman") return { exitCode: 0, output: scenario.stored ?? "" };
      if (args[0] === "systemctl" && args[1] === "is-active") {
        const output = args
          .slice(2)
          .map((name) => stateOf(name.replace(/\.service$/, "")))
          .join("\n");
        const gate = scenario.gate;
        if (gate !== undefined && gatePending) {
          gatePending = false;
          return Effect.promise(async () => {
            await gate;
            return { exitCode: 0, output };
          });
        }
        return { exitCode: 0, output };
      }
      if (args[0] === "systemctl" && args[1] === "list-units") {
        // The units systemd reports as active or activating, as --state=active,activating prints them.
        const listed = active.map((name) => {
          const description =
            orphans.includes(name) && scenario.orphanDescription !== undefined
              ? scenario.orphanDescription
              : `Scalia replica ${name}`;
          return `${name}.service loaded ${stateOf(name)} running ${description}`;
        });
        return { exitCode: 0, output: [AGENT_SERVICE, ...listed].join("\n") };
      }
      if (args[0] === "systemctl" && args[1] === "show" && args.includes("FragmentPath")) {
        // One block per unit: a replica's fragment is generator output, another service's is a packaged unit.
        const blocks = args
          .filter((arg) => arg.endsWith(".service"))
          .map((arg) => arg.replace(/\.service$/, ""))
          .map(
            (name) =>
              `Id=${name}.service\nFragmentPath=${
                active.includes(name)
                  ? `/run/systemd/generator/${name}.service`
                  : `/usr/lib/systemd/system/${name}.service`
              }\n`,
          );
        return { exitCode: 0, output: blocks.join("\n") };
      }
      if (args[0] === "systemctl" && args[1] === "show")
        return { exitCode: 0, output: shownText() };
      if (args[0] === "systemctl" && args[1] === "daemon-reload")
        return {
          exitCode: scenario.reload ?? 0,
          output: scenario.reload ? "unit generator failed" : "",
        };
      if (args[0] === "systemctl" && args[1] === "stop")
        return {
          exitCode: scenario.stopExit ?? 0,
          output: scenario.stopExit ? "unit could not be stopped" : "",
        };
      if (args[0] === "systemctl" && args[1] === "cat")
        return { exitCode: 0, output: catText(args[2]) };
      if (args[0] === "cosign")
        return {
          exitCode: scenario.cosign ?? 0,
          output:
            scenario.cosignOutput ??
            (scenario.cosign === 1 ? "Error: no matching signatures:" : ""),
        };
      if (args[0] === "cryptsetup" && args[1] === "luksErase")
        return { exitCode: scenario.eraseFails ? 1 : 0, output: "keyslot erase failed" };
      if (args[0] === "openssl") {
        if (args.includes("-checkend"))
          return { exitCode: scenario.certificate === "expired" ? 1 : 0, output: "" };
        return scenario.certificate === "unparseable"
          ? { exitCode: 1, output: "unable to load certificate" }
          : { exitCode: 0, output: "" };
      }
      return { exitCode: 0, output: "" };
    },
    {
      ...(unit === undefined && scenario.unitText === undefined
        ? {}
        : {
            [UNIT_FILE]: scenario.unitText ?? renderedUnit(unit ?? reference),
          }),
      ...Object.fromEntries(
        Object.entries(scenario.otherUnits ?? {}).map(([name, text]) => [
          `${QUADLET_DIR}/${name}.container`,
          text,
        ]),
      ),
      ...(scenario.trusted ? { [`${TRUST_DIR}/org.pub`]: PEM } : {}),
      ...(scenario.certificate === undefined
        ? {}
        : {
            [IDENTITY_PATH]: JSON.stringify({
              vmId: "vm-1",
              certificatePem: CERT,
              panelVersion: "1",
            }),
          }),
      ...(scenario.luks
        ? {
            "/dev/mapper/scalia-state": "",
            [STATE_VOLUME_FILE]: "volume",
            [TPM_KEY_FILE]: "key",
            [`${SEALED_DIR}/web.sealed`]: "sealed-bytes",
          }
        : {}),
    },
    {},
    {
      [QUADLET_DIR]:
        unit === undefined && scenario.unitText === undefined ? [] : ["web-1.container"],
      ...(scenario.dropIns ? { "/etc/systemd/system/web-1.service.d": [] } : {}),
      ...(scenario.trusted ? { [TRUST_DIR]: ["org.pub"] } : {}),
      ...(scenario.luks ? { [SEALED_DIR]: ["web.sealed"] } : {}),
      // The agent state directory: identity.json, the saved desired state, and the vault marker the wipe keeps.
      [STATE_DIRS[2]]: ["state"],
      [AGENT_STATE_DIR]: ["identity.json", "desired.json", VAULT_MARKER_FILE],
    },
    scenario.identityUnreadable ? [IDENTITY_PATH] : [],
    scenario.unwritable ?? [],
  );
  // handleLine answers each request with one JSON object on one line, so the parse yields an object.
  const run = (op: unknown) =>
    Effect.runPromise(handleLine(JSON.stringify(op)).pipe(Effect.provide(host.layer))).then(
      (line) => JSON.parse(line) as Record<string, unknown>,
    );
  return { ...host, run };
};

const storedDigest = `${reference}\n`;

test("the three operations decode from the contract, and the contract decodes them back unchanged", () => {
  for (const op of [replicaStart, replicaStop, diskWipe]) {
    const decoded = decodeRequest(JSON.stringify(op));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.value).toEqual(op);
    expect(Schema.decodeUnknownSync(AgentOperation)(op)).toEqual(op);
    expect(OPERATION_NAMES).toContain(op.op);
  }
});

test("a malformed VM operation is refused before any check runs", () => {
  const malformed = [
    { ...diskWipe, confirm: "erase" },
    { ...diskWipe, confirm: undefined },
    { ...replicaStart, imageDigest: `sha256:${"B".repeat(64)}` },
    { ...replicaStart, desiredVersion: 0 },
    { ...replicaStop, replicaId: "web/1" },
  ];
  for (const op of malformed) {
    const decoded = decodeRequest(JSON.stringify(op));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error.kind).toBe("invalid-operation");
  }
});

test("replica.start starts the replica once its image is stored, installed and signed", async () => {
  const host = hostFor({ stored: storedDigest, unit: reference, trusted: true, cosign: 0 });
  const reply = await host.run(replicaStart);
  expect(reply).toEqual({ ok: true, op: "replica.start" });
  expect(host.calls).toContainEqual(["systemctl", "start", "web-1.service"]);
  expect(host.calls.some((args) => args[0] === "cosign" && args.at(-1) === reference)).toBe(true);
  // systemd loads the unit (daemon-reload), the image it reports is checked, and only then is the replica started.
  const argv = host.calls.map((args) => args.join(" "));
  expect(argv.indexOf("systemctl daemon-reload")).toBeLessThan(
    argv.indexOf("systemctl cat web-1.service"),
  );
  expect(argv.indexOf("systemctl cat web-1.service")).toBeLessThan(
    argv.indexOf("systemctl start web-1.service"),
  );
});

// Bug replica-duplicate-ip: units left by an old release held the same address as live ones, and Podman 4.9 started them all;
// ARP flapped between the containers. A start whose address a running replica holds is refused.
test("replica.start refuses a unit whose address another running replica holds, and names it", async () => {
  const holder = renderedUnit(reference).replaceAll("web-1", "web-0");
  const host = hostFor({
    stored: storedDigest,
    unit: reference,
    trusted: true,
    cosign: 0,
    running: ["web-0"],
    otherUnits: { "web-0": holder },
  });
  const reply = await host.run(replicaStart);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/10\.96\.0\.34.*web-0/);
  expect(String(reply.fix).length).toBeGreaterThan(0);
  expect(host.calls).not.toContainEqual(["systemctl", "start", "web-1.service"]);
});

test("replica.start refuses, with a cause and a fix, and starts nothing, in each case that would make the move unsafe", async () => {
  const cases: ReadonlyArray<readonly [string, Scenario, RegExp]> = [
    [
      "the replica already runs",
      { running: ["web-1"], stored: storedDigest, unit: reference, trusted: true },
      /already runs/,
    ],
    [
      "the digest is not in the image store",
      { stored: "", unit: reference, trusted: true },
      /not in the image store/,
    ],
    ["no unit is installed", { stored: storedDigest, trusted: true }, /no unit for replica web-1/],
    [
      "the installed unit runs another image",
      { stored: storedDigest, unit: otherReference, trusted: true },
      /runs registry\.internal\/app@sha256:c+, not/,
    ],
    [
      "the installed unit has two Image lines",
      {
        stored: storedDigest,
        trusted: true,
        unitText: `[Unit]\nDescription=web-1\n\n[Container]\nImage=${reference}\nImage=${otherReference}\n`,
      },
      /does not have exactly one well-formed Image= line \(2 found\)/,
    ],
    [
      "systemd's generated unit runs another image than the file",
      { stored: storedDigest, unit: reference, loaded: otherReference, trusted: true, cosign: 0 },
      /runs registry\.internal\/app@sha256:c+, not/,
    ],
    [
      "systemd's daemon-reload fails",
      { stored: storedDigest, unit: reference, trusted: true, cosign: 0, reload: 1 },
      /daemon-reload exited 1/,
    ],
    [
      "no organization key is trusted",
      { stored: storedDigest, unit: reference },
      /no trusted signing key/,
    ],
    [
      "no trusted key verifies the signature",
      { stored: storedDigest, unit: reference, trusted: true, cosign: 1 },
      /verifies against an organization key/,
    ],
    [
      "the registry refuses the signature lookup",
      {
        stored: storedDigest,
        unit: reference,
        trusted: true,
        cosign: 1,
        cosignOutput:
          "Error: GET https://registry.internal/v2/app/manifests/sha256:x: UNAUTHORIZED",
      },
      /signature check for .* failed: cosign could not read the signatures/,
    ],
    [
      "cosign cannot run",
      { stored: storedDigest, unit: reference, trusted: true, cosign: -1 },
      /signature check for .* failed/,
    ],
  ];
  for (const [name, scenario, cause] of cases) {
    const host = hostFor(scenario);
    const reply = await host.run(replicaStart);
    expect(reply.ok, name).toBe(false);
    expect(reply.kind, name).toBe("executor");
    expect(String(reply.cause), name).toMatch(cause);
    expect(String(reply.fix).length, name).toBeGreaterThan(0);
    expect(
      host.calls.filter((args) => args[0] === "systemctl" && args[1] === "start"),
      name,
    ).toEqual([]);
  }
});

test("a registry failure while checking the signature is refused with the registry fix, not the re-sign fix", async () => {
  const host = hostFor({
    stored: storedDigest,
    unit: reference,
    trusted: true,
    cosign: 1,
    cosignOutput: "Error: GET https://registry.internal/v2/app/manifests/sha256:x: UNAUTHORIZED",
  });
  const reply = await host.run(replicaStart);
  expect(reply.ok).toBe(false);
  expect(String(reply.fix)).toMatch(/registry/);
  expect(String(reply.fix)).not.toMatch(/re-sign|sign the image/);
});

test("a unit with other than one Image line has no image, so no unit is read as running a copy", () => {
  expect(imageOfUnit(`[Container]\nImage=${reference}\n`)).toBe(reference);
  expect(imageOfUnit(`[Container]\nImage=${reference}\nImage=${otherReference}\n`)).toBeUndefined();
  expect(
    imageOfUnit(`[Container]\nImage=${reference}\n  Image=${otherReference}\n`),
  ).toBeUndefined();
  expect(imageOfUnit("[Container]\nImage=\n")).toBeUndefined();
  expect(imageOfUnit("[Container]\n")).toBeUndefined();
});

test("replica.stop stops a replica that runs here, and refuses one that does not", async () => {
  const running = hostFor({ running: ["web-1"] });
  expect(await running.run(replicaStop)).toEqual({ ok: true, op: "replica.stop" });
  expect(running.calls).toContainEqual(["systemctl", "stop", "web-1.service"]);

  const absent = hostFor({});
  const reply = await absent.run(replicaStop);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/does not run on this VM/);
  expect(String(reply.fix).length).toBeGreaterThan(0);
  expect(absent.calls.filter((args) => args[0] === "systemctl" && args[1] === "stop")).toEqual([]);
});

// Bug replica-stop-keeps-unit: replica.stop only stopped the unit. Its Quadlet file stayed, with WantedBy=multi-user.target, so a
// reboot started every stopped replica again, on an address a live replica may have been given since. The stop removes the file.
test("replica.stop removes the replica's Quadlet file after the unit stops", async () => {
  const running = hostFor({ running: ["web-1"] });
  expect(await running.run(replicaStop)).toEqual({ ok: true, op: "replica.stop" });
  expect(running.removed).toContain("/etc/containers/systemd/web-1.container");
});

// Bug refused-start-leaves-unit: a start refused before it loaded the unit (the signature check) left the Quadlet file, and the
// rollback's stop was refused (not running). The file is WantedBy=multi-user.target, so a reboot would start the unverified copy.
test("replica.stop removes the Quadlet file of a replica that is installed but never ran", async () => {
  const installed = hostFor({ unit: reference });
  expect(await installed.run(replicaStop)).toEqual({ ok: true, op: "replica.stop" });
  expect(installed.removed).toContain("/etc/containers/systemd/web-1.container");
  expect(installed.calls.filter((args) => args[0] === "systemctl" && args[1] === "stop")).toEqual(
    [],
  );
});

test("two requests that touch the same replica run one after the other: the second waits for the first", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  const host = fakeHost(
    (args) => {
      if (args[0] === "podman") return { exitCode: 0, output: storedDigest };
      if (args[0] === "systemctl" && args[1] === "is-active")
        return {
          exitCode: 0,
          output: args
            .slice(2)
            .map((unit) => (started && unit === "web-1.service" ? "active" : "inactive"))
            .join("\n"),
        };
      if (args[0] === "systemctl" && args[1] === "cat")
        return {
          exitCode: 0,
          output: `# /run/systemd/generator/web-1.service\nExecStart=/usr/bin/podman run ${reference} sleep`,
        };
      if (args[0] === "systemctl" && args[1] === "show")
        return { exitCode: 0, output: shownFor(reference) };
      // The start is held open until the test releases it, so a second request arrives while the first is running.
      if (args[0] === "systemctl" && args[1] === "start")
        return Effect.promise(async () => {
          await gate;
          started = true;
          return { exitCode: 0, output: "" };
        });
      if (args[0] === "openssl")
        return { exitCode: args.includes("-checkend") ? 1 : 0, output: "" };
      return { exitCode: 0, output: "" };
    },
    {
      [UNIT_FILE]: renderedUnit(reference),
      [`${TRUST_DIR}/org.pub`]: PEM,
      [IDENTITY_PATH]: JSON.stringify({ vmId: "vm-1", certificatePem: CERT, panelVersion: "1" }),
    },
    {},
    { [QUADLET_DIR]: ["web-1.container"], [TRUST_DIR]: ["org.pub"] },
  );
  // One runtime for both requests, as the live host has: its lock is shared by every request.
  const runtime = ManagedRuntime.make(host.layer);
  try {
    const start = runtime.runPromise(handleLine(JSON.stringify(replicaStart)));
    for (
      let attempt = 0;
      attempt < 200 && !host.calls.some((args) => args[1] === "start");
      attempt += 1
    )
      await new Promise((resolve) => setTimeout(resolve, 5));
    // The wipe's check would see no running replica and an expired certificate if it ran now: it must wait.
    let wipeAnswered = false;
    const wipe = runtime.runPromise(handleLine(JSON.stringify(diskWipe))).then((line) => {
      wipeAnswered = true;
      return JSON.parse(line) as Record<string, unknown>;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(wipeAnswered).toBe(false);
    release();
    expect(JSON.parse(await start)).toEqual({ ok: true, op: "replica.start" });
    const reply = await wipe;
    expect(reply.ok).toBe(false);
    expect(String(reply.cause)).toMatch(/replica\(s\) still run/);
    // Only the staged key of cosign is removed, by cosign itself; no state is.
    expect(host.removed.filter((path) => !path.startsWith("/run/scalia/keys/"))).toEqual([]);
  } finally {
    await runtime.dispose();
  }
});

test("disk.wipe removes the state and the replica units once no replica runs and the certificate has expired", async () => {
  const host = hostFor({ certificate: "expired", unit: reference });
  expect(await host.run(diskWipe)).toEqual({ ok: true, op: "disk.wipe" });
  // The vault record (vault.json) lives in the key directory and stays, as the tombstone: the vault refuses after the wipe
  // instead of falling back to the root disk. The key files are removed one by one.
  const [keysDir, edgeDir, agentNetDir] = STATE_DIRS;
  expect(host.removed).toContain(edgeDir);
  // Bug wipe-keeps-edge-keys: the certificate pairs Caddy serves (with their private keys) go too.
  expect(host.removed).toContain(EDGE_CERT_DIR);
  expect(host.removed).not.toContain(keysDir);
  expect(host.removed).toContain(TPM_KEY_FILE);
  expect(host.removed).toContain(UNIT_FILE);
  // Old expectation: the whole agent-net directory (/var/lib/scalia) was removed. Now its state goes entry by entry, and the
  // vault marker stays: agent-net's first boot reads it, so the wiped VM is not provisioned again by its next start.
  expect(host.removed).not.toContain(agentNetDir);
  expect(host.removed).not.toContain(VAULT_MARKER_PATH);
  expect(host.removed).toContain(`${AGENT_STATE_DIR}/desired.json`);
  expect(host.files).toContainEqual([VAULT_MARKER_PATH, '{"option":"wiped"}\n']);
  expect(host.files).toContainEqual([VAULT_RECORD_FILE, '{"option":"wiped"}\n']);
});

test("disk.wipe refuses while a replica runs or the certificate is still live, and removes nothing", async () => {
  const running = hostFor({ running: ["web-1"], certificate: "expired" });
  const busy = await running.run(diskWipe);
  expect(busy.ok).toBe(false);
  expect(String(busy.cause)).toMatch(/replica\(s\) still run/);
  expect(running.removed).toEqual([]);

  const live = hostFor({ certificate: "live" });
  const valid = await live.run(diskWipe);
  expect(valid.ok).toBe(false);
  expect(String(valid.cause)).toMatch(/certificate is still valid/);
  expect(String(valid.fix).length).toBeGreaterThan(0);
  expect(live.removed).toEqual([]);
});

test("a running replica whose unit has two Image lines still blocks the wipe", async () => {
  const host = hostFor({
    running: ["web-1"],
    certificate: "expired",
    unitText: `[Unit]\nDescription=web-1\n\n[Container]\nImage=${reference}\nImage=${otherReference}\n`,
  });
  const reply = await host.run(diskWipe);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/replica\(s\) still run on this VM: web-1/);
  expect(host.removed).toEqual([]);
});

test("a certificate that openssl cannot read refuses the wipe, and nothing is removed", async () => {
  const host = hostFor({ certificate: "unparseable" });
  const reply = await host.run(diskWipe);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/does not hold a certificate openssl can read/);
  expect(String(reply.fix).length).toBeGreaterThan(0);
  expect(host.removed).toEqual([]);
  expect(host.timeline.some((entry) => entry.startsWith("remove"))).toBe(false);
});

test("a certificate check that cannot read the identity file refuses the wipe", async () => {
  const host = hostFor({ certificate: "expired", identityUnreadable: true });
  const reply = await host.run(diskWipe);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/could not check whether .* exists/);
  expect(host.removed).toEqual([]);
});

test("disk.wipe overwrites the keys while the volume is mounted, releases the volume, erases its keyslots, then removes the key files before identity.json", async () => {
  const host = hostFor({ certificate: "expired", luks: true, unit: reference });
  expect(await host.run(diskWipe)).toEqual({ ok: true, op: "disk.wipe" });

  const at = (entry: string) => {
    const index = host.timeline.indexOf(entry);
    expect(index, entry).toBeGreaterThanOrEqual(0);
    return index;
  };
  const order = [
    at(`write-text ${VAULT_MARKER_PATH}`),
    at(`write-text ${VAULT_RECORD_FILE}`),
    at(`write ${TPM_KEY_FILE}`),
    at(`write ${SEALED_DIR}/web.sealed`),
    at(`run umount ${SEALED_DIR}`),
    at("run cryptsetup close scalia-state"),
    at(`run cryptsetup luksErase --batch-mode ${STATE_VOLUME_FILE}`),
    at(`remove ${TPM_KEY_FILE}`),
    at(`remove ${SEALED_DIR}`),
    at("remove /var/lib/caddy"),
    at(`remove ${UNIT_FILE}`),
    at(`remove ${IDENTITY_PATH}`),
    at(`remove ${AGENT_STATE_DIR}/desired.json`),
  ];
  expect(order).toEqual([...order].sort((a, b) => a - b));

  // Each key file gets zeros of its own length, written over the file in place.
  expect(host.overwritten).toEqual([
    [TPM_KEY_FILE, new Uint8Array("key".length)],
    [`${SEALED_DIR}/web.sealed`, new Uint8Array("sealed-bytes".length)],
  ]);
});

test("a wiped mark that cannot be written refuses the wipe before any key is overwritten or removed", async () => {
  for (const unwritable of [VAULT_RECORD_FILE, VAULT_MARKER_PATH]) {
    const host = hostFor({
      certificate: "expired",
      luks: true,
      unit: reference,
      unwritable: [unwritable],
    });
    const reply = await host.run(diskWipe);
    expect(reply.ok).toBe(false);
    expect(String(reply.cause)).toContain(`${unwritable} could not be written as the wiped marker`);
    expect(String(reply.fix).length).toBeGreaterThan(0);
    expect(host.overwritten).toEqual([]);
    expect(host.removed).toEqual([]);
    expect(host.timeline.some((entry) => entry.startsWith("run cryptsetup luksErase"))).toBe(false);
  }
});

test("a keyslot erase that fails stops the wipe before anything is removed", async () => {
  const host = hostFor({ certificate: "expired", luks: true, unit: reference, eraseFails: true });
  const reply = await host.run(diskWipe);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/luksErase .* exited 1/);
  expect(host.removed).toEqual([]);
});

test("a disk.wipe without the exact confirm word is refused, and the fix names the word", () => {
  const decoded = decodeRequest(JSON.stringify({ op: "disk.wipe", confirm: "yes" }));
  expect(decoded.ok).toBe(false);
  if (!decoded.ok) {
    expect(decoded.error.kind).toBe("invalid-operation");
    expect(decoded.error.fix).toContain("erase-state-disk");
  }
});

const otherImage = `registry.internal/other@sha256:${"d".repeat(64)}`;
const generatedHeader = "# /run/systemd/generator/web-1.service";
const startable: Scenario = { stored: storedDigest, unit: reference, trusted: true, cosign: 0 };
const isStart = (args: ReadonlyArray<string>) => args[0] === "systemctl" && args[1] === "start";
const isCat = (args: ReadonlyArray<string>) => args[0] === "systemctl" && args[1] === "cat";

const waitUntil = async (condition: () => boolean) => {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
};

test("a unit in activating (restart backoff) counts as running: the wipe refuses, and replica.start refuses to add a copy", async () => {
  const wiping = hostFor({ state: "activating", certificate: "expired", unit: reference });
  const busy = await wiping.run(diskWipe);
  expect(busy.ok).toBe(false);
  expect(String(busy.cause)).toMatch(/replica\(s\) still run on this VM: web-1/);
  expect(String(busy.fix).length).toBeGreaterThan(0);
  expect(wiping.calls.filter((args) => args[1] === "stop")).toEqual([]);
  expect(wiping.removed).toEqual([]);

  const starting = hostFor({ ...startable, state: "activating" });
  const reply = await starting.run(replicaStart);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/already runs/);
  expect(starting.calls.filter(isStart)).toEqual([]);
});

test("a stopped replica unit is stopped before its file is removed, and systemd reloads once the file is gone", async () => {
  const host = hostFor({ state: "failed", certificate: "expired", unit: reference });
  expect(await host.run(diskWipe)).toEqual({ ok: true, op: "disk.wipe" });
  const stop = "run systemctl stop web-1.service";
  const reload = "run systemctl daemon-reload";
  for (const entry of [stop, `remove ${UNIT_FILE}`, reload])
    expect(host.timeline, entry).toContain(entry);
  const at = (entry: string) => host.timeline.indexOf(entry);
  expect(at(stop)).toBeLessThan(at(`remove ${UNIT_FILE}`));
  expect(at(`remove ${UNIT_FILE}`)).toBeLessThan(at(reload));
});

test("a unit that cannot be stopped refuses the wipe, and no key or file is touched", async () => {
  const host = hostFor({ certificate: "expired", luks: true, unit: reference, stopExit: 1 });
  const reply = await host.run(diskWipe);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/systemctl stop web-1\.service exited 1/);
  expect(String(reply.fix).length).toBeGreaterThan(0);
  expect(host.overwritten).toEqual([]);
  expect(host.removed).toEqual([]);
});

test("a query waits for a disk.wipe that holds the exec lock, and reads the host after the wipe", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const host = hostFor({ certificate: "expired", unit: reference, gate });
  // One runtime for both requests, as the live host has: its lock is shared by every request.
  const runtime = ManagedRuntime.make(host.layer);
  try {
    const wipe = runtime.runPromise(handleLine(JSON.stringify(diskWipe)));
    await waitUntil(() => host.calls.some((args) => args[1] === "is-active"));
    let answered = false;
    const query = runtime
      .runPromise(handleLine(JSON.stringify({ op: "replicas.list" })))
      .then((line) => {
        answered = true;
        return JSON.parse(line) as Record<string, unknown>;
      });
    await new Promise((resolve) => setTimeout(resolve, 30));
    // The wipe is held inside its check: the query's own is-active call must not run yet.
    expect(answered).toBe(false);
    expect(host.calls.filter((args) => args[1] === "is-active")).toHaveLength(1);
    release();
    expect(JSON.parse(await wipe)).toEqual({ ok: true, op: "disk.wipe" });
    expect(await query).toEqual({ ok: true, op: "replicas.list", replicas: [] });
    // The query's is-active call came after the wipe removed the identity: it saw the host the wipe left.
    expect(host.timeline.lastIndexOf("run systemctl is-active web-1.service")).toBeGreaterThan(
      host.timeline.indexOf(`remove ${IDENTITY_PATH}`),
    );
  } finally {
    await runtime.dispose();
  }
});

test("a Mount= line, or an image mounted or run through another key, is refused at the start and nothing starts", async () => {
  const mount = `Mount=type=image,source=${otherImage}`;
  const installedWithMount = renderedUnit(reference).replace(
    "[Container]\n",
    `[Container]\n${mount}\n`,
  );
  const cases: ReadonlyArray<readonly [string, Scenario, RegExp]> = [
    [
      "the installed unit carries a Mount= line",
      { ...startable, unitText: installedWithMount },
      /outside the allow-list.*Mount in \[Container\]/,
    ],
    [
      "systemd loads a Mount= line",
      {
        ...startable,
        loadedTexts: [
          `${generatedHeader}\nExecStart=/usr/bin/podman run ${reference} sleep\n${mount}\n`,
        ],
      },
      /carries a Mount= line/,
    ],
    [
      "ExecStart mounts another image",
      {
        ...startable,
        loadedTexts: [
          `${generatedHeader}\nExecStart=/usr/bin/podman run --mount=type=image,source=${otherImage} ${reference} sleep\n`,
        ],
      },
      /runs --mount=type=image/,
    ],
    [
      "a cleanup key runs podman run",
      {
        ...startable,
        loadedTexts: [
          `${generatedHeader}\nExecStartPre=/usr/bin/podman run ${otherImage} true\nExecStart=/usr/bin/podman run ${reference} sleep\n`,
        ],
      },
      /carries ExecStartPre/,
    ],
  ];
  for (const [name, scenario, cause] of cases) {
    const host = hostFor(scenario);
    const reply = await host.run(replicaStart);
    expect(reply.ok, name).toBe(false);
    expect(String(reply.cause), name).toMatch(cause);
    expect(String(reply.fix).length, name).toBeGreaterThan(0);
    expect(host.calls.filter(isStart), name).toEqual([]);
  }
});

test("the ExecStart of a loaded unit is read in each form systemd accepts: spaced, indented and continued", async () => {
  const refused: ReadonlyArray<readonly [string, string]> = [
    [
      "an ExecStart with a space before the =",
      `${generatedHeader}\nExecStart=/usr/bin/podman run ${reference} sleep\nExecStart =/usr/bin/podman run ${otherImage} sleep\n`,
    ],
    [
      "an indented ExecStart",
      `${generatedHeader}\nExecStart=/usr/bin/podman run ${reference} sleep\n   ExecStart=/usr/bin/podman run ${otherImage} sleep\n`,
    ],
    [
      "another image on a continuation line",
      `${generatedHeader}\nExecStart=/usr/bin/podman run ${reference} \\\n  ${otherImage} sleep\n`,
    ],
  ];
  for (const [name, text] of refused) {
    const host = hostFor({ ...startable, loadedTexts: [text] });
    const reply = await host.run(replicaStart);
    expect(reply.ok, name).toBe(false);
    expect(String(reply.cause), name).toMatch(/runs .*@sha256:d+, not/);
    expect(host.calls.filter(isStart), name).toEqual([]);
  }
  // The reference on a continuation line is the one run, and Quadlet's cleanup lines are allowed.
  const continued = `${generatedHeader}\nExecStart=/usr/bin/podman run \\\n  --name=web-1 \\\n  ${reference} sleep\nExecStartPre=/bin/rm -f /run/web-1.cid\nExecStopPost=-/usr/bin/podman rm -f -i --cidfile=/run/web-1.cid\n`;
  const host = hostFor({ ...startable, loadedTexts: [continued] });
  expect(await host.run(replicaStart)).toEqual({ ok: true, op: "replica.start" });
  expect(host.calls.filter(isStart)).toHaveLength(1);
});

test("a unit that systemd loads differently on the second read, just before the start, refuses and starts nothing", async () => {
  const good = `${generatedHeader}\nExecStart=/usr/bin/podman run ${reference} sleep\n`;
  const changed = `${generatedHeader}\nExecStart=/usr/bin/podman run ${otherImage} sleep\n`;
  const host = hostFor({ ...startable, loadedTexts: [good, changed] });
  const reply = await host.run(replicaStart);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/changed between two reads/);
  expect(String(reply.fix).length).toBeGreaterThan(0);
  expect(host.calls.filter(isCat)).toHaveLength(2);
  expect(host.calls.filter(isStart)).toEqual([]);
  const argv = host.calls.map((args) => args.join(" "));
  expect(argv.indexOf("systemctl daemon-reload")).toBeLessThan(
    argv.indexOf("systemctl cat web-1.service"),
  );
});

test("a drop-in next to the generated unit is refused, even when the generated unit alone names the reference", async () => {
  // The drop-in resets ExecStart to a command that is not an image. The generated unit alone would pass.
  const withDropIn = `${generatedHeader}\nExecStart=/usr/bin/podman run ${reference} sleep\n# /etc/systemd/system/web-1.service.d/override.conf\n[Service]\nExecStart=/bin/sh -c "sleep 1"\n`;
  const host = hostFor({ ...startable, loadedTexts: [withDropIn] });
  const reply = await host.run(replicaStart);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/not only its generated unit/);
  expect(String(reply.cause)).toContain("override.conf");
  expect(String(reply.fix).length).toBeGreaterThan(0);
  expect(host.calls.filter(isStart)).toEqual([]);
});

// The text systemctl cat prints for web-1 when systemd generated its unit from the image given and the Exec line given.
const generatedWith = (execStart: string) => `${generatedHeader}\nExecStart=${execStart}\n`;

test("a unit whose key is outside its rule is refused at the start, by name, and nothing starts", async () => {
  // The unit a quadlet.apply of a root container with the host's network and the state directory mounted would install.
  const root = renderedUnit(reference)
    .replace("User=10000", "User=0")
    .replace("Network=prod-app", "Network=host")
    .replace("[Container]\n", "[Container]\nVolume=/var/lib/scalia-exec:/loot:rw\n");
  const host = hostFor({ ...startable, unitText: root });
  const reply = await host.run(replicaStart);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/User=0 \(needs a non-zero UID\)/);
  expect(String(reply.cause)).toMatch(/Network=host/);
  expect(String(reply.fix).length).toBeGreaterThan(0);
  expect(host.calls.filter(isStart)).toEqual([]);
});

test("a loaded command that carries a flag its keys do not allow is refused at the start, and nothing starts", async () => {
  const cases: ReadonlyArray<readonly [string, string, RegExp]> = [
    ["--network host (spaced)", `--network host ${reference}`, /--network=host/],
    ["--network=host", `--network=host ${reference}`, /--network=host/],
    ["--userns=host", `--userns=host ${reference}`, /--userns=host/],
    ["--user=0", `--user=0 ${reference}`, /--user=0/],
    [
      "a state volume, read-write",
      `-v /var/lib/scalia-exec:/loot:rw ${reference}`,
      /-v \/var\/lib\/scalia-exec:\/loot:rw/,
    ],
    ["--privileged", `--privileged ${reference}`, /--privileged/],
  ];
  for (const [name, flags, cause] of cases) {
    const host = hostFor({
      ...startable,
      loadedTexts: [generatedWith(`/usr/bin/podman run ${flags} sleep`)],
    });
    const reply = await host.run(replicaStart);
    expect(reply.ok, name).toBe(false);
    expect(String(reply.cause), name).toMatch(/which the replica's keys do not allow/);
    expect(String(reply.cause), name).toMatch(cause);
    expect(host.calls.filter(isStart), name).toEqual([]);
  }
});

test("a mismatch between the command systemd started and the verified image stops the unit and refuses", async () => {
  // The read before the start matched and the start ran; the read after it names another image, so the copy that runs is wrong.
  const host = hostFor({
    ...startable,
    shownTexts: [shownFor(reference), shownFor(otherImage)],
  });
  const reply = await host.run(replicaStart);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/runs .*@sha256:d+, not/);
  expect(String(reply.cause)).toMatch(/web-1\.service was stopped/);
  expect(String(reply.fix).length).toBeGreaterThan(0);
  const argv = host.calls.map((args) => args.join(" "));
  expect(argv.indexOf("systemctl start web-1.service")).toBeGreaterThanOrEqual(0);
  expect(argv.indexOf("systemctl stop web-1.service")).toBeGreaterThan(
    argv.indexOf("systemctl start web-1.service"),
  );
});

test("a drop-in loaded after the start, or a show that cannot be read, stops the unit and refuses", async () => {
  // The read before the start is clean in both cases, so each problem is one that only the read after the start can see.
  const dropIn = hostFor({
    ...startable,
    shownTexts: [
      shownFor(reference),
      shownFor(reference).replace(
        "DropInPaths=\n",
        "DropInPaths=/etc/systemd/system/web-1.service.d/x.conf\n",
      ),
    ],
  });
  const dropped = await dropIn.run(replicaStart);
  expect(dropped.ok).toBe(false);
  expect(String(dropped.cause)).toMatch(/drop-ins/);
  expect(dropIn.calls.filter(isStart)).toHaveLength(1);
  expect(dropIn.calls.filter((args) => args[1] === "stop")).toEqual([
    ["systemctl", "stop", "web-1.service"],
  ]);

  const unreadable = hostFor({ ...startable, shownTexts: [shownFor(reference), ""] });
  const blind = await unreadable.run(replicaStart);
  expect(blind.ok).toBe(false);
  expect(String(blind.cause)).toMatch(/printed no command/);
  expect(unreadable.calls.filter(isStart)).toHaveLength(1);
  expect(unreadable.calls.filter((args) => args[1] === "stop")).toEqual([
    ["systemctl", "stop", "web-1.service"],
  ]);
});

test("an ExecStartPre that runs another image is refused before the start, and nothing starts or stops", async () => {
  // The loaded file is clean: only the read of systemctl show carries this Exec key, so only that read can refuse it.
  const hook = `ExecStartPre={ path=/usr/bin/podman ; argv[]=/usr/bin/podman run ${otherImage} true ; ignore_errors=no ; pid=0 ; code=(null) ; status=0/0 }\n`;
  const host = hostFor({ ...startable, shown: `${hook}${shownFor(reference)}` });
  const reply = await host.run(replicaStart);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/carries ExecStartPre, which runs a command/);
  expect(String(reply.fix).length).toBeGreaterThan(0);
  expect(host.calls.filter(isStart)).toEqual([]);
  expect(host.calls.filter((args) => args[1] === "stop")).toEqual([]);

  // The cleanup lines Quadlet writes (a removal and podman rm) are the replica's own, and do not refuse the start.
  const cleanup = `ExecStartPre={ path=/bin/rm ; argv[]=/bin/rm -f /run/web-1.cid ; ignore_errors=yes ; pid=0 ; code=(null) ; status=0/0 }\nExecStopPost={ path=/usr/bin/podman ; argv[]=/usr/bin/podman rm -f -i --cidfile=/run/web-1.cid ; ignore_errors=yes ; pid=0 ; code=(null) ; status=0/0 }\n${shownFor(reference)}`;
  const allowed = hostFor({ ...startable, shown: cleanup });
  expect(await allowed.run(replicaStart)).toEqual({ ok: true, op: "replica.start" });
  expect(allowed.calls.filter(isStart)).toHaveLength(1);
});

test("a second ExecStart that runs another image is refused before the start, and nothing starts", async () => {
  // systemd keeps every ExecStart line of a unit; the second one runs an image the verification never saw.
  const host = hostFor({ ...startable, shown: `${shownFor(reference)}${shownFor(otherImage)}` });
  const reply = await host.run(replicaStart);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/runs registry\.internal\/other@sha256:d+, not/);
  expect(host.calls.filter(isStart)).toEqual([]);
});

test("a drop-in that is there before the reload is refused before the reload, and nothing starts", async () => {
  const host = hostFor({ ...startable, dropIns: true });
  const reply = await host.run(replicaStart);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/drop-ins for web-1\.service/);
  expect(String(reply.cause)).toContain("/etc/systemd/system/web-1.service.d");
  expect(String(reply.fix)).toMatch(/remove those drop-in directories/);
  const argv = host.calls.map((args) => args.join(" "));
  expect(argv).not.toContain("systemctl daemon-reload");
  expect(host.calls.filter(isStart)).toEqual([]);
});

test("an active replica unit whose file was removed still blocks the wipe", async () => {
  const host = hostFor({ orphans: ["web-2"], certificate: "expired" });
  const reply = await host.run(diskWipe);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/replica\(s\) still run on this VM: web-2/);
  expect(String(reply.fix).length).toBeGreaterThan(0);
  expect(host.calls.filter((args) => args[1] === "stop")).toEqual([]);
  expect(host.removed).toEqual([]);
});

test("a loaded unit with a changed description and no file still blocks the wipe: the description does not decide", async () => {
  // A replica whose description was changed to nginx: its fragment is still the generator's, so it runs as a replica.
  const host = hostFor({
    orphans: ["web-2"],
    orphanDescription: "nginx",
    certificate: "expired",
  });
  const reply = await host.run(diskWipe);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/replica\(s\) still run on this VM: web-2/);
  expect(host.removed).toEqual([]);
});

test("a wipe with no identity file refuses: the certificate is unknown, so nothing is removed", async () => {
  const host = hostFor({ unit: reference });
  const reply = await host.run(diskWipe);
  expect(reply.ok).toBe(false);
  expect(String(reply.cause)).toMatch(/is absent, so the VM certificate is unknown/);
  expect(String(reply.fix)).toMatch(/identity\.json/);
  expect(host.removed).toEqual([]);
  expect(host.overwritten).toEqual([]);
});

// Bug (assessed 2026-11-28, sc004 run): `systemctl cat` also prints the Quadlet source of the unit in an [X-Container] section
// (its keys are the installed file's, checked by quadlet.apply and ignored by systemd). The loaded-unit check read that
// Exec= line as a command systemd runs, so replica.start refused a unit that was the verified one.
test("replica.start starts a unit whose loaded text also shows the Quadlet source in [X-Container]", async () => {
  const loaded = [
    generatedHeader,
    "[Unit]",
    "Description=Scalia replica web-1",
    "",
    "[X-Container]",
    `Image=${reference}`,
    'Exec="sleep" "86400"',
    "",
    "[Service]",
    `ExecStart=/usr/bin/podman run --name=web-1 ${reference} sleep 86400`,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
  const host = hostFor({ ...startable, loadedTexts: [loaded] });
  const reply = await host.run(replicaStart);
  expect(reply).toEqual({ ok: true, op: "replica.start" });
});

// Bug (assessed 2026-11-28, sc004 run): Quadlet generates ExecStop= next to ExecStopPost= to remove the container on stop. The
// loaded-unit check allowed the cleanup keys ExecStartPre and ExecStopPost, but not ExecStop, so it refused every generated unit.
test("replica.start accepts the cleanup ExecStop that Quadlet generates to remove the container", async () => {
  const loaded = [
    generatedHeader,
    "[Unit]",
    "Description=Scalia replica web-1",
    "",
    "[Service]",
    `ExecStart=/usr/bin/podman run --name=web-1 ${reference} sleep 86400`,
    "ExecStop=/usr/bin/podman rm -v -f -i --cidfile=%t/%N.cid",
    "ExecStopPost=-/usr/bin/podman rm -v -f -i --cidfile=%t/%N.cid",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
  const host = hostFor({ ...startable, loadedTexts: [loaded] });
  const reply = await host.run(replicaStart);
  expect(reply).toEqual({ ok: true, op: "replica.start" });
});

// Bug (assessed 2026-11-28, sc004 run): Quadlet makes systemd set one variable on every replica unit, its own unit name
// (PODMAN_SYSTEMD_UNIT). The loaded-unit check refused any environment, so it refused every generated unit.
test("replica.start accepts the one environment variable Quadlet sets, its own unit name, and refuses any other", async () => {
  const ok = hostFor({
    ...startable,
    shown: `${shownFor(reference)}Environment=PODMAN_SYSTEMD_UNIT=web-1.service\n`,
  });
  expect(await ok.run(replicaStart)).toEqual({ ok: true, op: "replica.start" });

  const other = hostFor({
    ...startable,
    shown: `${shownFor(reference)}Environment=PODMAN_SYSTEMD_UNIT=web-1.service SECRET=1\n`,
  });
  const refused = await other.run(replicaStart);
  expect(refused).toMatchObject({ ok: false });
});

// Bug (assessed 2026-11-28, sc004 run): the store lookup matched the image's own digest only. An image pulled by a digest its
// manifest does not carry (a re-pushed manifest) is listed under its repo digests, so replica.start refused it although the
// digest was pulled and stored. The lookup reads the repo digests, and accepts the one the start names.
test("replica.start accepts an image stored under the digest it names, even when it is listed as one of its repo digests", async () => {
  const other = `registry.internal/other@sha256:${"c".repeat(64)}`;
  const host = hostFor({
    stored: `[${other} ${reference}]\n`,
    unit: reference,
    trusted: true,
    cosign: 0,
  });
  expect(await host.run(replicaStart)).toEqual({ ok: true, op: "replica.start" });
});

// Bug (assessed 2026-11-28, sc004 run): replica.start reported success for a unit that started and then crash-looped (Restart=
// always): the start command exited 0 while the unit restarted with exit 127. A unit that does not stay active is refused and stopped.
test("replica.start refuses a unit that does not stay active after its start, and stops it", async () => {
  const host = hostFor({ ...startable, state: "inactive", afterStart: "activating" });
  const reply = await host.run(replicaStart);
  expect(reply).toMatchObject({ ok: false });
  expect(host.calls).toContainEqual(["systemctl", "start", "web-1.service"]);
  expect(host.calls).toContainEqual(["systemctl", "stop", "web-1.service"]);
});
