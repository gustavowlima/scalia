import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The state volume's unit (images/bootc/app/config/systemd/scalia-state-luks.service) runs its shell lines as root with the
// absolute paths of the image. This test runs the same lines through sh, with the absolute /usr/bin and /usr/sbin paths
// pointed at recording fakes, and checks the order of the steps and that a failed step leaves no loop device attached.

const UNIT = `${import.meta.dir}/../../../images/bootc/app/config/systemd/scalia-state-luks.service`;
const LOOP = "/dev/loop7";
const LOOP_LINE = /^\/dev\/loop\d+$/;
const MACHINE_ID = "0123456789abcdef0123456789abcdef";
const MAPPER = `scalia-state-${MACHINE_ID}`;

// The shell script of one unit line (`Key=[-]/bin/sh -c '<script>'`), with the absolute tool paths pointed at `binDir`.
const scriptOf = (unit: string, key: string, binDir: string): string => {
  const line = unit.split("\n").find((text) => text.startsWith(`${key}=`));
  if (line === undefined) throw new Error(`${key} is not in the unit`);
  const body = line.slice(key.length + 1).replace(/^-/, "");
  if (!body.startsWith("/bin/sh -c '")) throw new Error(`${key} is not a sh -c line`);
  const script = body.slice(body.indexOf("'") + 1, body.lastIndexOf("'"));
  // systemd expands %m to the machine id before the shell runs; the test does the same (bug state-mapper-shared-kernel).
  return script
    .replaceAll("%m", MACHINE_ID)
    .replaceAll("/usr/bin/", `${binDir}/`)
    .replaceAll("/usr/sbin/", `${binDir}/`);
};

// Every fake answers the calls the unit makes. losetup keeps the loop devices of the volume file in FAKE_LOOPS, so a
// detach is visible. cryptsetup keeps the mapper as the file FAKE_MAPPER: open creates it, close removes it, and status
// exits 0 while it exists (4 when it does not), as the real one does. FAKE_FAIL names one command ("umount", or
// "cryptsetup close") that exits 1 before it takes effect.
const FAKE = `#!/bin/sh
name=$(basename "$0")
echo "$name $*" >> "$FAKE_LOG"
case "\${FAKE_FAIL:-}" in
  "$name"|"$name $1") exit 1 ;;
esac
case "$name $1" in
  "cryptsetup open") touch "$FAKE_MAPPER"; exit 0 ;;
  "cryptsetup close") /bin/rm -f "$FAKE_MAPPER"; exit 0 ;;
  "cryptsetup status") if [ -e "$FAKE_MAPPER" ]; then exit 0; fi; exit 4 ;;
  "losetup --find") echo "$FAKE_LOOP" >> "$FAKE_LOOPS"; echo "$FAKE_LOOP"; exit 0 ;;
  "losetup -j") cat "$FAKE_LOOPS" 2>/dev/null; exit 0 ;;
  "losetup --detach")
    grep -v -x "$2" "$FAKE_LOOPS" > "$FAKE_LOOPS.tmp" 2>/dev/null
    mv "$FAKE_LOOPS.tmp" "$FAKE_LOOPS"
    exit 0 ;;
esac
exit 0
`;

type Env = { dir: string; binDir: string; loops: string; mapper: string };

const setup = async (): Promise<Env> => {
  const dir = mkdtempSync(join(tmpdir(), "scalia-unit-"));
  const binDir = join(dir, "bin");
  const loops = join(dir, "loops");
  mkdirSync(binDir);
  await Bun.write(loops, "");
  for (const name of [
    "cryptsetup",
    "losetup",
    "umount",
    "mount",
    "udevadm",
    "systemd-creds",
    "rm",
  ]) {
    const file = join(binDir, name);
    await Bun.write(file, FAKE);
    chmodSync(file, 0o755);
  }
  return { dir, binDir, loops, mapper: join(dir, "mapper") };
};

// Runs one unit line through sh. Each run gets its own log; the loop devices and the mapper carry over between runs. The
// stderr of the line is what the journal would get.
const runLine = async (env: Env, key: "ExecStart" | "ExecStop" | "ExecStopPost", fail = "") => {
  const unit = await Bun.file(UNIT).text();
  const log = join(env.dir, `log-${crypto.randomUUID()}`);
  const proc = Bun.spawn(["/bin/sh", "-c", scriptOf(unit, key, env.binDir)], {
    env: {
      PATH: `${env.binDir}:/usr/bin:/bin`,
      FAKE_LOG: log,
      FAKE_LOOPS: env.loops,
      FAKE_LOOP: LOOP,
      FAKE_MAPPER: env.mapper,
      FAKE_FAIL: fail,
    },
    stdout: "ignore",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  const text = await Bun.file(log)
    .text()
    .catch(() => "");
  return { code, stderr, calls: text.split("\n").filter((line) => line.length > 0) };
};

const attached = async (env: Env) =>
  (await Bun.file(env.loops).text()).split("\n").filter((line) => LOOP_LINE.test(line));

test("the mount point is made by ExecStartPre, before the ExecStart that mounts it", async () => {
  const unit = await Bun.file(UNIT).text();
  const pre = unit.indexOf("ExecStartPre=/usr/bin/install -d -m 0700 /var/lib/scalia-exec/sealed");
  const start = unit.indexOf("ExecStart=/bin/sh");
  expect(pre).toBeGreaterThan(-1);
  expect(pre).toBeLessThan(start);
});

test("a clean start attaches, opens, settles and mounts; a clean stop unmounts, closes and detaches, in that order", async () => {
  const env = await setup();
  try {
    const start = await runLine(env, "ExecStart");
    expect(start.code).toBe(0);
    expect(start.calls).toEqual([
      "losetup -j /var/lib/scalia-exec/state.luks -n -O NAME",
      "losetup --find --show /var/lib/scalia-exec/state.luks",
      `cryptsetup open --type luks2 --key-file /var/lib/scalia-exec/state.passphrase /dev/loop7 ${MAPPER}`,
      "rm -f /run/scalia/luks/state.key",
      "udevadm settle",
      `mount -t ext4 -o nodev,nosuid,noexec /dev/mapper/${MAPPER} /var/lib/scalia-exec/sealed`,
      // The EXIT trap of the start script removes the key again.
      "rm -f /run/scalia/luks/state.key",
    ]);
    expect(await attached(env)).toEqual([LOOP]);

    const stop = await runLine(env, "ExecStop");
    expect(stop.code).toBe(0);
    expect(stop.calls).toEqual([
      "umount /var/lib/scalia-exec/sealed",
      `cryptsetup close ${MAPPER}`,
      "losetup -j /var/lib/scalia-exec/state.luks -n -O NAME",
      "losetup --detach /dev/loop7",
    ]);
    expect(await attached(env)).toEqual([]);
  } finally {
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test("a failed umount is a failed stop: the close and the detach do not run in ExecStop", async () => {
  const env = await setup();
  try {
    expect((await runLine(env, "ExecStart")).code).toBe(0);
    const stop = await runLine(env, "ExecStop", "umount");
    expect(stop.code).not.toBe(0);
    expect(stop.calls).toEqual(["umount /var/lib/scalia-exec/sealed"]);
    expect(await attached(env)).toEqual([LOOP]);
  } finally {
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test("a failed cryptsetup open leaves the loop device attached until ExecStopPost detaches it, and removes the key", async () => {
  const env = await setup();
  try {
    const start = await runLine(env, "ExecStart", "cryptsetup open");
    expect(start.code).not.toBe(0);
    expect(await attached(env)).toEqual([LOOP]);

    const post = await runLine(env, "ExecStopPost");
    expect(post.code).toBe(0);
    expect(post.calls).toEqual([
      `cryptsetup close ${MAPPER}`,
      "losetup -j /var/lib/scalia-exec/state.luks -n -O NAME",
      "losetup --detach /dev/loop7",
      "rm -f /run/scalia/luks/state.key",
      `cryptsetup status ${MAPPER}`,
    ]);
    expect(await attached(env)).toEqual([]);
  } finally {
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test("a failed mount is cleaned up the same way: ExecStopPost detaches the loop device", async () => {
  const env = await setup();
  try {
    const start = await runLine(env, "ExecStart", "mount");
    expect(start.code).not.toBe(0);
    expect(await attached(env)).toEqual([LOOP]);
    expect((await runLine(env, "ExecStopPost")).code).toBe(0);
    expect(await attached(env)).toEqual([]);
  } finally {
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test("ExecStopPost with nothing attached only closes, finds no loop device, and removes the key", async () => {
  const env = await setup();
  try {
    const post = await runLine(env, "ExecStopPost");
    expect(post.code).toBe(0);
    expect(post.calls).toEqual([
      `cryptsetup close ${MAPPER}`,
      "losetup -j /var/lib/scalia-exec/state.luks -n -O NAME",
      "rm -f /run/scalia/luks/state.key",
      `cryptsetup status ${MAPPER}`,
    ]);
  } finally {
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test("a close that fails leaves the cleanup going, and a warning with the fix in the journal", async () => {
  const env = await setup();
  try {
    expect((await runLine(env, "ExecStart")).code).toBe(0);
    const post = await runLine(env, "ExecStopPost", "cryptsetup close");
    // The unit's failure prefix is kept: the line exits 0, so the unit is not failed a second time.
    expect(post.code).toBe(0);
    // The cleanup went on past the failed close: the loop device is released and the key removed.
    expect(post.calls).toContain("losetup --detach /dev/loop7");
    expect(post.calls).toContain("rm -f /run/scalia/luks/state.key");
    expect(post.stderr).toContain("scalia-state: the mapper is still open after the close");
    expect(post.stderr).toContain("Fix: run cryptsetup close scalia-state");
    expect(await attached(env)).toEqual([]);
  } finally {
    rmSync(env.dir, { recursive: true, force: true });
  }
});

test("a clean stop leaves no warning in the journal", async () => {
  const env = await setup();
  try {
    expect((await runLine(env, "ExecStart")).code).toBe(0);
    expect((await runLine(env, "ExecStop")).code).toBe(0);
    const post = await runLine(env, "ExecStopPost");
    expect(post.code).toBe(0);
    expect(post.stderr).toBe("");
  } finally {
    rmSync(env.dir, { recursive: true, force: true });
  }
});
