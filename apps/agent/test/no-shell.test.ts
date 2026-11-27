import { expect, test } from "bun:test";

// FR-063 (T030): no input from the panel may become a shell string. The scan is textual and
// deliberately simple: it flags the call shapes that run a shell, not every possible alias.
const SHELL_CALLS: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  // exec("...") and execSync("...") from child_process, not method calls like re.exec(line)
  { name: "exec()", pattern: /(?<![\w$.])exec(?:Sync)?\s*\(/ },
  { name: "child_process.exec()", pattern: /child_process\.exec(?:Sync)?\s*\(/ },
  // spawn(..., { shell: true }) may span lines, so match up to shell: true with no ';' between
  { name: "spawn() with shell: true", pattern: /\bspawn(?:Sync)?\s*\([^;]*?shell\s*:\s*true/ },
  // Bun.spawn fed a template string (a shell line) instead of an argv array
  {
    name: "Bun.spawn with template string",
    pattern: /Bun\.spawn(?:Sync)?\s*\(\s*\{?\s*(?:cmd\s*:\s*)?`/,
  },
  // Bun's shell tagged template
  { name: "Bun.$ template", pattern: /Bun\.\$\s*`/ },
];

const SCANNED_ROOTS = [`${import.meta.dir}/../src`, `${import.meta.dir}/../../api/src`];

const findOffenders = async (): Promise<string[]> => {
  const offenders: string[] = [];
  const glob = new Bun.Glob("**/*.{ts,tsx,js,mjs}");
  for (const root of SCANNED_ROOTS) {
    for await (const relative of glob.scan({ cwd: root })) {
      const path = `${root}/${relative}`;
      const text = await Bun.file(path).text();
      for (const { name, pattern } of SHELL_CALLS) {
        if (pattern.test(text)) offenders.push(`${path}: ${name}`);
      }
    }
  }
  return offenders;
};

test("no source file runs a shell string (FR-063)", async () => {
  const offenders = await findOffenders();
  expect(offenders, `shell calls found:\n${offenders.join("\n")}`).toEqual([]);
});

test("the scan itself detects each shell call shape", () => {
  const samples = [
    'exec("rm -rf " + dir)',
    "execSync(`ls`)",
    'spawn("sh", ["-c", cmd], { shell: true })',
    "Bun.spawn(`sh -c x`)",
    "Bun.spawn({ cmd: `ls` })",
    "await Bun.$`ls`",
  ];
  for (const sample of samples) {
    expect(SHELL_CALLS.some(({ pattern }) => pattern.test(sample))).toBe(true);
  }
  const safe = ['Bun.spawn(["ls", dir])', "const m = re.exec(line)", 'spawn("podman", args)'];
  for (const sample of safe) {
    expect(SHELL_CALLS.some(({ pattern }) => pattern.test(sample))).toBe(false);
  }
});
