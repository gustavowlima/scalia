// doctor.mjs as a process in a scratch project, with an empty HOME so the developer's own skills and MCPs do not count.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const DOCTOR = join(dirname(fileURLToPath(import.meta.url)), "doctor.mjs");
const AGENTS = (tool) =>
  `<!-- beyond-ai:start -->\n<!-- beyond-ai:end -->\n<!-- design-source:start -->\n- Tool: ${tool}\n<!-- design-source:end -->\n`;

function project(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "beyond-doctor-"));
  const home = mkdtempSync(join(tmpdir(), "beyond-home-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return { dir, home };
}

function doctor({ dir, home }, tool = "claude-code") {
  const r = spawnSync("node", [DOCTOR, ...(tool ? ["--tool", tool] : [])], {
    cwd: dir,
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

const row = (out, status, kind, name) =>
  new RegExp(`^${status}\\s+${kind}\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "m").test(
    out,
  );

test("doctor needs a known tool", () => {
  const r = doctor(project(), null);
  assert.equal(r.code, 2);
  assert.match(r.out, /Pass --tool/);
});

test("every design source the setup offers is known to doctor", () => {
  for (const tool of ["figma", "pencil", "openpencil"]) {
    const { out } = doctor(project({ "AGENTS.md": AGENTS(tool) }));
    assert.doesNotMatch(out, /Unknown tool/, tool);
    assert.ok(row(out, "OPTIONAL", "mcp", `${tool} MCP`), tool);
  }
});

test("design tooling is listed only with a design source, and never required", () => {
  const without = doctor(project({ "AGENTS.md": AGENTS("none") })).out;
  assert.doesNotMatch(without, /impeccable/);
  const withDesign = doctor(project({ "AGENTS.md": AGENTS("figma") })).out;
  assert.ok(row(withDesign, "OPTIONAL", "skill", "impeccable"));
  assert.ok(row(withDesign, "OPTIONAL", "devDependency", "@google/design.md"));
});

test("a vendored skill must be in skills-lock.json and mirrored for Claude Code", () => {
  const skill = "---\nname: security-audit\n---\n";
  const p = project({
    "AGENTS.md": AGENTS("none"),
    ".agents/skills/security-audit/SKILL.md": skill,
  });
  const bare = doctor(p).out;
  assert.ok(row(bare, "OPTIONAL", "skill-pin", "security-audit not in skills-lock.json"));
  assert.ok(row(bare, "MISSING", "sync", ".agents/skills -> .claude/skills"));
  writeFileSync(join(p.dir, "skills-lock.json"), '{"skills":{"security-audit":{}}}');
  mkdirSync(join(p.dir, ".claude/skills/security-audit"), { recursive: true });
  writeFileSync(join(p.dir, ".claude/skills/security-audit/SKILL.md"), skill);
  const done = doctor(p).out;
  assert.doesNotMatch(done, /skill-pin/);
  assert.ok(row(done, "OK", "sync", ".agents/skills -> .claude/skills"));
  assert.ok(row(done, "OK", "skill", "security-audit"));
});

test("a UI project needs Playwright with webServer and a seed, and no healer", () => {
  const p = project({
    "AGENTS.md": AGENTS("none"),
    "package.json": '{"dependencies":{"react":"19"}}',
    ".claude/agents/playwright-test-healer.md": "x",
  });
  const out = doctor(p).out;
  assert.ok(row(out, "MISSING", "playwright", "playwright.config with webServer"));
  assert.ok(row(out, "OPTIONAL", "playwright", "healer agent installed"));
  assert.ok(row(out, "MISSING", "devDependency", "@playwright/test"));
});

test("a check approved three times is flagged for recalibration", () => {
  const line = "2026-10-26 | tests | a.test.ts | x | y\n";
  const out = doctor(
    project({
      "AGENTS.md": AGENTS("none"),
      ".specify/memory/overrides.md": line.repeat(3),
    }),
  ).out;
  assert.match(out, /"tests" approved 3 times/);
});
