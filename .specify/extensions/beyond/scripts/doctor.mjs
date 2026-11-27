#!/usr/bin/env node
// Checks what the AI workflow needs for the current coding tool. Exit 1 if a required item is missing.
// Usage: node .specify/extensions/beyond/scripts/doctor.mjs --tool <claude-code|codex|antigravity|cursor>
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const req = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "requirements.json"), "utf8"),
);
const cwd = process.cwd();
const home = homedir();
const tool = process.argv.includes("--tool")
  ? process.argv[process.argv.indexOf("--tool") + 1]
  : null;
if (!req.tools.includes(tool)) {
  console.error(`Pass --tool <${req.tools.join("|")}>`);
  process.exit(2);
}
const appliesTo = (item) =>
  (!item.tools || item.tools.includes(tool)) &&
  (!item.platforms || item.platforms.includes(process.platform));

const resolve = (p) =>
  p.startsWith("~") ? join(home, p.slice(1)) : isAbsolute(p) ? p : join(cwd, p);
const read = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
const readJson = (p) => {
  try {
    return JSON.parse(read(p));
  } catch {
    return null;
  }
};

// A skill is installed if some root contains <name>/SKILL.md (plugins nest a few levels deep).
function findSkill(dir, name, depth = 7) {
  if (depth < 0 || !existsSync(dir)) return null;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = join(dir, e.name);
    if (e.name === name && existsSync(join(p, "SKILL.md"))) return p;
    if (e.isDirectory()) {
      const hit = findSkill(p, name, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

// MCP server names from the tool's config files (JSON "mcpServers" or Codex TOML [mcp_servers.<name>]).
function mcpServerNames() {
  const names = new Set();
  for (const spec of req.mcpConfigs[tool]) {
    const [kind, p] = spec.split(/:(.+)/);
    const file = resolve(p);
    if (kind === "toml") {
      for (const m of (read(file) ?? "").matchAll(/^\s*\[mcp_servers\.["']?([^\]"'.]+)/gm))
        names.add(m[1].toLowerCase());
    } else {
      const j = readJson(file);
      for (const obj of [j, j?.projects?.[cwd]])
        Object.keys(obj?.mcpServers ?? {}).forEach((n) => names.add(n.toLowerCase()));
    }
  }
  return names;
}

const agentsMd = read(join(cwd, "AGENTS.md")) ?? "";
const sourceMatch = agentsMd.match(/design-source:start[\s\S]*?- Tool:\s*(\S+)/);
const source =
  sourceMatch && sourceMatch[1].toUpperCase() !== "UNSET" ? sourceMatch[1].toLowerCase() : null;
// Design tooling is required only when the project has a design source (items marked "when": "design").
const hasDesign = !!source && source !== "none";
const pkg = readJson(join(cwd, "package.json"));
const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
// ponytail: UI detected from JS framework dependencies only; server-rendered UIs (Django, Rails) are not detected
const hasUi = hasDesign || req.uiDependencies.some((d) => d in deps);
const needed = (item) =>
  appliesTo(item) && (item.when !== "design" || hasDesign) && (item.when !== "ui" || hasUi);
const results = [];
const add = (kind, name, ok, fix, optional = false) =>
  results.push({ kind, name, ok, fix, optional });

for (const b of req.binaries.filter(appliesTo)) {
  add(
    "binary",
    b.name,
    spawnSync(b.name, ["--version"], { stdio: "ignore", shell: process.platform === "win32" })
      .status === 0,
    b.install,
  );
}

for (const e of req.specKitExtensions) {
  add(
    "speckit-ext",
    e,
    existsSync(join(cwd, ".specify", "extensions", e, "extension.yml")),
    `beyond ai init  (or: specify extension add ${e})`,
  );
}

const roots = [...new Set(req.skillRoots[tool])].map(resolve);
for (const s of req.skills.filter(needed)) {
  const found = roots.some((r) => findSkill(r, s.name));
  const inRepo = existsSync(join(cwd, ".agents", "skills", s.name, "SKILL.md"));
  // Design tooling is suggested, never required: design gaps never block.
  add(
    "skill",
    s.name,
    found,
    !found && inRepo
      ? 'In .agents/skills but not visible to this tool: see the "sync" row'
      : s.install,
    s.optional || s.when === "design",
  );
}
// Third-party skills vendored in the repo must come from the skills CLI, which records source and hash in skills-lock.json.
const lockedSkills = Object.keys(readJson(join(cwd, "skills-lock.json"))?.skills ?? {});
for (const s of req.skills.filter((s) => s.pin && needed(s))) {
  if (
    existsSync(join(cwd, ".agents", "skills", s.name, "SKILL.md")) &&
    !lockedSkills.includes(s.name)
  ) {
    add("skill-pin", `${s.name} not in skills-lock.json (copied by hand?)`, false, s.install, true);
  }
}
for (const r of req.rulesFallback.filter(appliesTo))
  add(
    "rules",
    r.name,
    r.paths.some((p) => existsSync(resolve(p))),
    r.install,
  );

// Claude Code reads only .claude/skills: every skill in .agents/skills must be mirrored there and current.
if (tool === "claude-code" && existsSync(join(cwd, ".agents", "skills"))) {
  const stale = readdirSync(join(cwd, ".agents", "skills")).filter((n) => {
    const source = read(join(cwd, ".agents", "skills", n, "SKILL.md"));
    return source !== null && read(join(cwd, ".claude", "skills", n, "SKILL.md")) !== source;
  });
  add(
    "sync",
    ".agents/skills -> .claude/skills",
    stale.length === 0,
    `beyond ai sync-skills  (missing or outdated: ${stale.join(", ")})`,
  );
}

const servers = mcpServerNames();
const hasMcp = (aliases) => [...servers].some((n) => aliases.some((a) => n.includes(a)));
const ds = source && req.designSources[source];
if (!source)
  add("design-source", "AGENTS.md design source", false, "Run speckit.beyond.setup", true);
else if (!ds)
  add(
    "design-source",
    source,
    false,
    `Unknown tool "${source}". Add it to requirements.json.`,
    true,
  );
else if (ds.mcp.length) add("mcp", `${source} MCP`, hasMcp(ds.mcp), ds.install, true);
for (const m of req.optionalMcp) add("mcp", m.name, hasMcp(m.mcp), m.install, true);

add(
  "agents-md",
  "beyond-ai block in AGENTS.md",
  agentsMd.includes("beyond-ai:start"),
  "beyond ai init",
);
add(
  "agents-md",
  "CLAUDE.md imports AGENTS.md",
  tool !== "claude-code" || /^@AGENTS\.md\s*$/m.test(read(join(cwd, "CLAUDE.md")) ?? ""),
  'Add a line "@AGENTS.md" to CLAUDE.md',
);
const lines = agentsMd.split("\n").length;
add(
  "agents-md",
  `AGENTS.md size (${lines} lines)`,
  lines <= req.agentsMdMaxLines,
  "Loaded every session: move details to the constitution or skills",
  true,
);

// Project-local overrides win over the kit and Spec Kit core: make them visible.
const overridesDir = join(cwd, ".specify", "templates", "overrides");
const localOverrides = existsSync(overridesDir)
  ? readdirSync(overridesDir).filter((f) => !f.startsWith("."))
  : [];
if (localOverrides.length) {
  add(
    "overrides",
    `local template overrides: ${localOverrides.join(", ")}`,
    false,
    "They replace the kit and core templates for this project; keep them only if intended",
    true,
  );
}

// Checks the developer keeps approving are miscalibrated: surface them so the kit can be tuned.
const overrides = (read(join(cwd, ".specify", "memory", "overrides.md")) ?? "")
  .split("\n")
  .map((l) => l.split("|")[1]?.trim())
  .filter(Boolean);
const counts = overrides.reduce(
  (acc, check) => acc.set(check, (acc.get(check) ?? 0) + 1),
  new Map(),
);
for (const [check, n] of counts) {
  if (n >= req.overrideAlertThreshold) {
    add(
      "overrides",
      `"${check}" approved ${n} times`,
      false,
      "Recalibrate or drop this check (open an issue in the Beyond-cli repo)",
      true,
    );
  }
}

for (const d of req.devDependencies.filter(needed)) {
  add(
    "devDependency",
    d.name,
    !!deps[d.name],
    d.install ?? `npm i -D ${d.name} (pin the version)`,
    d.when === "design",
  );
}

// Screen tests need a config that starts the app, a seed test, and no healer (it rewrites expected results).
if (hasUi) {
  const configName = ["ts", "js", "mjs", "cjs"]
    .map((ext) => `playwright.config.${ext}`)
    .find((f) => existsSync(join(cwd, f)));
  const config = configName ? read(join(cwd, configName)) : "";
  add(
    "playwright",
    "playwright.config with webServer",
    /webServer/.test(config),
    "Run speckit.beyond.setup step 8 (webServer starts the app for screen tests)",
  );
  const testDir = config.match(/testDir:\s*['"`]([^'"`]+)/)?.[1] ?? ".";
  const seed = ["ts", "js"]
    .map((ext) => join(testDir, `seed.spec.${ext}`))
    .find((f) => existsSync(join(cwd, f)));
  add(
    "playwright",
    `seed test in ${testDir}`,
    !!seed,
    "Run speckit.beyond.setup step 8 (login and fixtures for screen tests)",
  );
  if (tool === "claude-code") {
    add(
      "playwright",
      "Playwright test agents (planner, generator)",
      existsSync(join(cwd, ".claude", "agents", "playwright-test-planner.md")),
      "npx playwright init-agents --loop=claude, then delete .claude/agents/playwright-test-healer.md",
      true,
    );
    if (existsSync(join(cwd, ".claude", "agents", "playwright-test-healer.md"))) {
      add(
        "playwright",
        "healer agent installed",
        false,
        "Delete .claude/agents/playwright-test-healer.md: it changes expected results and adds fixme",
        true,
      );
    }
  }
}

for (const r of results) {
  const status = r.ok ? "OK      " : r.optional ? "OPTIONAL" : "MISSING ";
  console.log(`${status} ${r.kind.padEnd(14)} ${r.name}${r.ok ? "" : `\n         fix: ${r.fix}`}`);
}
const missing = results.filter((r) => !r.ok && !r.optional);
if (results.some((r) => !r.ok && r.kind === "mcp"))
  console.log(
    "\nMCP servers can be configured outside the files read here. Confirm in your tool (e.g. /mcp) before installing.",
  );
console.log(
  missing.length ? `\n${missing.length} required item(s) missing.` : "\nAll required items found.",
);
process.exit(missing.length ? 1 : 0);
