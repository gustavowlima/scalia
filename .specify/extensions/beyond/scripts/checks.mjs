#!/usr/bin/env node
// Deterministic checks for AI-assisted work. Silent on success; prints failures and exits 1 (2 on setup errors).
// Usage: node checks.mjs [tests] [tokens] [spec] [coverage]   (default: tests tokens, plus coverage once the active spec is approved)
// tokens findings are design suggestions: printed as "warning:" lines, they never set the exit code.
// spec and coverage read the active feature from .specify/feature.json; tokens runs only when DESIGN.md exists.
// Diff base: merge-base with $BEYOND_BASE, else origin's default branch, else main/master/develop,
// plus uncommitted and untracked files. No base found fails loudly instead of checking less.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

// Test files across ecosystems: JS/TS, Python, Go, Rust, JVM, .NET, Ruby, PHP, Elixir.
const TEST_FILE =
  /(^|\/)(tests?|e2e|__tests__|spec)\/|\.(spec|test)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$|_test\.(py|go|exs)$|Tests?\.(java|kt|cs|php)$|_spec\.rb$/;
const SOURCE_FILE = /\.([cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|php|exs?|swift|feature)$/;
const UI_FILE = /\.(css|scss|sass|less|[jt]sx|vue|svelte|astro)$/;
const TOKEN_SOURCE = /(^|\/)[^/]*(tokens?|theme)[^/]*$|(^|\/)tailwind\.config\.[^/]+$/i;
// ponytail: common skip/focus markers per ecosystem; add new ones when a runner's marker slips through
const SKIP_MARK =
  /\b(test|it|describe)\.(skip|fixme|only|todo)\b|\b(xit|xdescribe|xtest)\s*\(|@pytest\.mark\.(skip|skipif|xfail)\b|\bpytest\.skip\(|\bt\.Skip(Now|f)?\(|#\[ignore\]|@(Disabled|Ignore)\b|\[(Ignore|Skip)\b|\bskip\s*\(\s*["']/;
// Visual baselines (Playwright toHaveScreenshot and similar): changing one changes an expected result.
const SNAPSHOT = /-snapshots\/.+\.(png|jpe?g|webp)$|__screenshots__\/.+\.(png|jpe?g|webp)$/;
const ASSERTION = /\bexpect\s*\(|\bassert\w*\b|\.should\b|\bt\.(Error|Fatal)f?\(|\bAssert\./;
// ponytail: regex heuristic, may flag "#face"-like anchors; switch to a CSS/JSX parser if noise matters
const RAW_VALUE = /#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?)\(|\[\d+(\.\d+)?px\]/;
const CUSTOM_PROPERTY = /^\s*--[\w-]+\s*:/;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// Installed tooling (Spec Kit, this kit, agent skills) is not project code.
const TOOLING = /^\.(specify|claude|agents|agent|codex|cursor|gemini)\//;

export function parseDiff(text) {
  const files = [];
  let current = null;
  let inHeader = false;
  let oldLine = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      current = {
        file: line.split(" b/").pop(),
        added: [],
        removed: [],
        removedAt: [],
        isNew: false,
      };
      files.push(current);
      inHeader = true;
    } else if (current && line.startsWith("@@")) {
      inHeader = false;
      oldLine = Number(line.match(/^@@ -(\d+)/)?.[1] ?? 0);
    } else if (inHeader) {
      if (line.startsWith("new file mode")) current.isNew = true;
    } else if (current && line.startsWith("+")) {
      current.added.push(line.slice(1));
    } else if (current && line.startsWith("-")) {
      current.removed.push(line.slice(1));
      current.removedAt.push(oldLine++);
    }
  }
  return files;
}

const SPEC_FILE = /(^|\/)specs\/([^/]+)\/spec\.md$/;
// Feature ids are hyphenated (039-slug, PROJ-7); the lookahead skips scoped packages like @axe-core/playwright.
const FEATURE_TAG = /@(?!(FR|SC)-\d)(\w+-[\w-]+)(?=[\s"'`]|$)/g;

// Feature tags on the nearest tagged line at or above `lineNo` (1-based): the test that holds that line.
// ponytail: nearest-tag heuristic; an untagged test under a tagged one borrows its tag
export function tagsAbove(text, lineNo) {
  const lines = text.split("\n");
  for (let i = Math.min(lineNo, lines.length) - 1; i >= 0; i--) {
    const tags = [...lines[i].matchAll(FEATURE_TAG)].map((m) => m[2]);
    if (tags.length) return tags;
  }
  return [];
}

// An assertion may change only with the spec of the feature its test is tagged with.
// Untagged tests fall back to the active feature's spec (specPath). oldText(file) returns the file at the diff base.
export function checkTests(files, specPath = null, oldText = () => null) {
  const specChanged = specPath !== null && files.some((f) => f.file === specPath);
  const changedFeatures = files.flatMap((f) => {
    const folder = f.file.match(SPEC_FILE)?.[2];
    return folder ? featureTags(folder) : [];
  });
  const failures = [];
  for (const f of files.filter((f) => SNAPSHOT.test(f.file) && !f.isNew && !specChanged)) {
    failures.push(
      `${f.file}: visual baseline changed or removed (needs developer approval) → ${f.file}`,
    );
  }
  for (const f of files.filter((f) => TEST_FILE.test(f.file) && !SNAPSHOT.test(f.file))) {
    for (const line of f.added) {
      if (SKIP_MARK.test(line))
        failures.push(`${f.file}: skips, focuses or disables a test → ${line.trim()}`);
    }
    // A removed assertion that comes back unchanged in the same file was moved, not changed.
    const readded = new Set(f.added.map((l) => l.trim()));
    const before = f.removed.length ? oldText(f.file) : null;
    f.removed.forEach((line, i) => {
      if (!ASSERTION.test(line) || readded.has(line.trim())) return;
      const tags = before && f.removedAt?.[i] ? tagsAbove(before, f.removedAt[i]) : [];
      const allowed = tags.length ? tags.some((t) => changedFeatures.includes(t)) : specChanged;
      if (!allowed) {
        failures.push(
          `${f.file}: assertion changed without a change to its feature's spec (needs developer approval) → ${line.trim()}`,
        );
      }
    });
  }
  return failures;
}

export function checkTokens(files) {
  const failures = [];
  for (const f of files) {
    if (!UI_FILE.test(f.file) || TOKEN_SOURCE.test(f.file) || TEST_FILE.test(f.file)) continue;
    for (const line of f.added) {
      if (RAW_VALUE.test(line) && !line.includes("var(--") && !CUSTOM_PROPERTY.test(line)) {
        failures.push(`${f.file}: raw value instead of a design token → ${line.trim()}`);
      }
    }
  }
  return failures;
}

// ponytail: word list heuristic, extend it when reviews keep catching the same vague terms
const VAGUE =
  /\b(fast|quick(ly)?|easy|easily|simple|intuitive|user-friendly|seamless(ly)?|robust|modern|appropriate(ly)?|properly|as needed|etc)\b/i;
const APPROVED = /\*\*Status\*\*:\s*Approved\b/;
const ids = (text, kind) => [...new Set(text.match(new RegExp(`\\b${kind}-\\d{3}\\b`, "g")) ?? [])];
const section = (spec, heading) =>
  spec.match(new RegExp(`### ${heading}[\\s\\S]*?(?=\\n##|$)`))?.[0] ?? "";

// Success criteria marked "post-release" are measured in production, not by tests.
function testableCriteria(spec) {
  return ids(
    section(spec, "Measurable Outcomes")
      .split("\n")
      .filter((l) => !/post-release/i.test(l))
      .join("\n"),
    "SC",
  );
}

export function checkSpec(spec, dir) {
  const failures = [];
  const frs = ids(section(spec, "Functional Requirements"), "FR");
  if (!frs.length) failures.push(`${dir}/spec.md: no functional requirements (FR-xxx)`);
  if (spec.includes("[NEEDS CLARIFICATION"))
    failures.push(`${dir}/spec.md: unresolved [NEEDS CLARIFICATION] (run clarify)`);
  for (const line of spec.split("\n")) {
    const id = line.match(/\*\*((FR|SC)-\d{3})\*\*/)?.[1];
    const vague = id && line.match(VAGUE)?.[0];
    if (vague)
      failures.push(
        `${dir}/spec.md: ${id} uses the vague term "${vague}"; state a measurable behavior`,
      );
  }
  for (const block of spec.match(/```mermaid[\s\S]*?```/g) ?? []) {
    for (const ref of ids(block, "FR")) {
      if (!frs.includes(ref))
        failures.push(
          `${dir}/spec.md: Mermaid references ${ref}, which is not a functional requirement`,
        );
    }
  }
  if (!failures.length && !APPROVED.test(spec)) {
    failures.push(
      `${dir}/spec.md: not approved; after anyone on the team approves, set "**Status**: Approved"`,
    );
  }
  return failures;
}

// A feature is tagged by its folder name or, for tracker folders like PROJ-7-slug, by the tracker id alone.
export function featureTags(folder) {
  const tracker = folder.match(/^[A-Z][A-Z0-9]*-\d+(?=-|$)/)?.[0];
  return tracker && tracker !== folder ? [folder, tracker] : [folder];
}

export function checkCoverage(spec, id, testSources) {
  const tags = featureTags(id).map((t) => new RegExp(`@${t}(?![\\w-])`));
  const lines = testSources
    .join("\n")
    .split("\n")
    .filter((l) => tags.some((tag) => tag.test(l)));
  const shown = featureTags(id).at(-1);
  return [...ids(section(spec, "Functional Requirements"), "FR"), ...testableCriteria(spec)]
    .filter((req) => !lines.some((l) => new RegExp(`@${req}\\b`).test(l)))
    .map((req) => `${req} has no test tagged "@${shown} @${req}"`);
}

function activeSpec(root) {
  const featureFile = join(root, ".specify", "feature.json");
  if (!existsSync(featureFile)) return null;
  const dir = JSON.parse(readFileSync(featureFile, "utf8")).feature_directory;
  const specFile = join(root, dir, "spec.md");
  return existsSync(specFile)
    ? { dir, id: basename(dir), path: `${dir}/spec.md`, text: readFileSync(specFile, "utf8") }
    : null;
}

function testSources(git, root) {
  return git("ls-files", "--cached", "--others", "--exclude-standard")
    .split("\n")
    .filter(
      (f) =>
        TEST_FILE.test(f) && SOURCE_FILE.test(f) && !TOOLING.test(f) && existsSync(join(root, f)),
    )
    .map((f) => readFileSync(join(root, f), "utf8"));
}

function tryGit(git, ...args) {
  try {
    return git(...args).trim();
  } catch {
    return null;
  }
}

function diffBase(git) {
  if (!tryGit(git, "rev-parse", "--verify", "HEAD")) return EMPTY_TREE; // no commits yet: everything is new
  if (process.env.BEYOND_BASE) {
    const base = tryGit(git, "merge-base", "HEAD", process.env.BEYOND_BASE);
    if (!base)
      throw new Error(`BEYOND_BASE "${process.env.BEYOND_BASE}" is not a branch or commit here.`);
    return base;
  }
  const remoteDefault = tryGit(git, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD")?.replace(
    "refs/remotes/",
    "",
  );
  for (const ref of [remoteDefault, "main", "master", "develop"].filter(Boolean)) {
    const base = tryGit(git, "merge-base", "HEAD", ref);
    if (base) return base;
  }
  throw new Error(
    "No base branch found (tried origin's default, main, master, develop). Set BEYOND_BASE.",
  );
}

function changedFiles(git, root, base) {
  const files = parseDiff(git("diff", "--no-color", "--no-ext-diff", "-U0", base));
  for (const file of git("ls-files", "--others", "--exclude-standard").split("\n")) {
    if ((TEST_FILE.test(file) && SOURCE_FILE.test(file)) || UI_FILE.test(file)) {
      files.push({ file, added: readFileSync(join(root, file), "utf8").split("\n"), removed: [] });
    }
  }
  return files.filter((f) => !TOOLING.test(f.file));
}

// An approved failure is logged as "<date> | <check> | <file> | <reported text> | <reason>" in
// .specify/memory/overrides.md; it silences exactly that failure, not the whole file.
export function withoutApproved(failures, overridesText) {
  const approvals = overridesText
    .split("\n")
    .map((l) => l.split("|").map((p) => p.trim()))
    .filter((p) => p.length >= 4);
  return failures.filter((failure) => {
    const file = failure.split(": ")[0];
    const reported = failure.split(" → ")[1]?.trim();
    return !(reported && approvals.some((p) => p[2] === file && p[3] === reported));
  });
}

function main(args) {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const git = (...a) =>
    execFileSync("git", a, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  const spec = activeSpec(root);
  const checks = args.length
    ? args
    : ["tests", "tokens", ...(spec && APPROVED.test(spec.text) ? ["coverage"] : [])];
  const base = checks.some((c) => c === "tests" || c === "tokens") ? diffBase(git) : null;
  const files = base ? changedFiles(git, root, base) : [];
  const oldText = (file) => tryGit(git, "show", `${base}:${file}`);
  const noFeature = (name) => [`${name}: no active feature in .specify/feature.json`];
  const run = {
    tests: () => checkTests(files, spec?.path ?? null, oldText),
    tokens: () => (existsSync(join(root, "DESIGN.md")) ? checkTokens(files) : []),
    spec: () => (spec ? checkSpec(spec.text, spec.dir) : noFeature("spec")),
    coverage: () =>
      spec ? checkCoverage(spec.text, spec.id, testSources(git, root)) : noFeature("coverage"),
  };

  const overridesFile = join(root, ".specify", "memory", "overrides.md");
  const approved = (list) =>
    withoutApproved(list, existsSync(overridesFile) ? readFileSync(overridesFile, "utf8") : "");
  const warnings = approved(checks.includes("tokens") ? run.tokens() : []);
  const failures = approved(
    checks
      .filter((c) => c !== "tokens")
      .flatMap((c) => (run[c] ? run[c]() : [`unknown check: ${c}`])),
  );
  if (warnings.length) console.error(warnings.map((w) => `warning: ${w}`).join("\n"));
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`checks: ${error.message}`);
    process.exit(2);
  }
}
