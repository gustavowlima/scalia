// checks.mjs as the agent runs it: a real git repo, the script as a process, exit codes and output.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CHECKS = join(dirname(fileURLToPath(import.meta.url)), "checks.mjs");
const SPEC = (status) =>
  `**Status**: ${status}\n\n### Functional Requirements\n\n- **FR-001**: When asked, the system MUST answer.\n`;
const TEST = (assertion) => `test("answers @001-answer @FR-001", () => {\n  ${assertion}\n});\n`;

function repo(branch = "main") {
  const dir = mkdtempSync(join(tmpdir(), "beyond-checks-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", branch);
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  const write = (file, text) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "c");
  };
  return { dir, git, write, commit };
}

// The developer's BEYOND_BASE must not leak into the repo under test.
function run(dir, args = [], env = {}) {
  const { BEYOND_BASE, ...clean } = process.env;
  const r = spawnSync("node", [CHECKS, ...args], {
    cwd: dir,
    env: { ...clean, ...env },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stderr };
}

function withAnsweringFeature(status = "Draft") {
  const r = repo();
  r.write(".specify/feature.json", '{"feature_directory": "specs/001-answer"}');
  r.write("specs/001-answer/spec.md", SPEC(status));
  r.write("tests/answer.test.ts", TEST("expect(answer()).toBe(42);"));
  r.commit();
  return r;
}

test("a repo with no commits checks everything as new", () => {
  const r = repo();
  r.write("tests/a.test.ts", 'test.only("a", () => {});\n');
  const { code, out } = run(r.dir);
  assert.equal(code, 1);
  assert.match(out, /skips, focuses or disables a test/);
});

test("an assertion change on main is caught before commit and passes with its feature's spec", () => {
  const r = withAnsweringFeature();
  r.write("tests/answer.test.ts", TEST("expect(answer()).toBe(43);"));
  const { code, out } = run(r.dir);
  assert.equal(code, 1);
  assert.match(
    out,
    /tests\/answer\.test\.ts: assertion changed without a change to its feature's spec/,
  );
  r.write("specs/001-answer/spec.md", `${SPEC("Draft")}\nAmended.\n`);
  assert.equal(run(r.dir).code, 0);
});

test("a committed change on a branch is compared with main; BEYOND_BASE moves the base", () => {
  const r = withAnsweringFeature();
  r.git("checkout", "-q", "-b", "feat");
  r.write("tests/answer.test.ts", TEST("expect(answer()).toBe(43);"));
  r.commit();
  assert.equal(run(r.dir).code, 1);
  assert.equal(run(r.dir, [], { BEYOND_BASE: "HEAD" }).code, 0);
});

test("checks fail loudly when they cannot pick a base", () => {
  const r = repo("trunk");
  r.write("a.txt", "a");
  r.commit();
  const none = run(r.dir);
  assert.equal(none.code, 2);
  assert.match(none.out, /No base branch found/);
  const unknown = run(r.dir, [], { BEYOND_BASE: "nope" });
  assert.equal(unknown.code, 2);
  assert.match(unknown.out, /BEYOND_BASE "nope"/);
});

test("the default run adds coverage only once the active spec is approved", () => {
  const r = withAnsweringFeature("Draft");
  r.write(
    "specs/001-answer/spec.md",
    `${SPEC("Draft")}- **FR-002**: When idle, the system MUST wait.\n`,
  );
  r.commit();
  assert.equal(run(r.dir).code, 0);
  r.write(
    "specs/001-answer/spec.md",
    `${SPEC("Approved")}- **FR-002**: When idle, the system MUST wait.\n`,
  );
  const { code, out } = run(r.dir);
  assert.equal(code, 1);
  assert.match(out, /FR-002 has no test tagged "@001-answer @FR-002"/);
});

test("an approved failure in overrides.md is silenced, and only that one", () => {
  const r = withAnsweringFeature();
  r.write("tests/answer.test.ts", TEST("expect(answer()).toBe(43);"));
  r.write(
    ".specify/memory/overrides.md",
    "2026-10-26 | tests | tests/answer.test.ts | expect(answer()).toBe(42); | the answer changed\n",
  );
  assert.equal(run(r.dir).code, 0);
});

test("an unknown check is a failure, not a silent pass", () => {
  const r = withAnsweringFeature();
  const { code, out } = run(r.dir, ["tset"]);
  assert.equal(code, 1);
  assert.match(out, /unknown check: tset/);
});
