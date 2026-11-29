import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRunDir, onStopSignal, RUN_DIR_NAME, removeRunDirOrReport } from "@/run-dir";

// The registry login crane writes into the run directory. The value is a placeholder, not a credential.
const LOGIN = '{"auths":{"zot.example.com":{"auth":"placeholder-login"}}}';

const bases: string[] = [];
afterEach(async () => {
  for (const base of bases.splice(0)) await rm(base, { recursive: true, force: true });
});

const newBase = async (): Promise<string> => {
  const base = await mkdtemp(`${tmpdir()}/import-image-test-`);
  bases.push(base);
  return base;
};

// A run directory that holds a login, as a run leaves it after crane has logged in.
const loginIn = async (root: string): Promise<void> => {
  await mkdir(`${root}/docker`);
  await Bun.write(`${root}/docker/config.json`, LOGIN);
};

describe("the run directory is removed when the run is stopped by a signal", () => {
  test("SIGTERM removes the login file and exits with 143, without sending a signal to the test process", async () => {
    const root = await createRunDir(await newBase());
    await loginIn(root);
    const exits: number[] = [];
    // The handler is synchronous: the removal is done when it returns, before the exit.
    onStopSignal(root, (code) => exits.push(code))("SIGTERM");
    expect(await Bun.file(`${root}/docker/config.json`).exists()).toBe(false);
    expect(exits).toEqual([143]);
  });

  test("SIGINT removes the login file and exits with 130", async () => {
    const root = await createRunDir(await newBase());
    await loginIn(root);
    const exits: number[] = [];
    onStopSignal(root, (code) => exits.push(code))("SIGINT");
    expect(await Bun.file(`${root}/docker/config.json`).exists()).toBe(false);
    expect(exits).toEqual([130]);
  });

  test("a removal that throws still exits with the signal code, and the handler does not throw", () => {
    const exits: number[] = [];
    const failingRemove = (): void => {
      throw new Error("EACCES: permission denied");
    };
    onStopSignal("/unused", (code) => exits.push(code), failingRemove)("SIGTERM");
    expect(exits).toEqual([143]);
  });

  test("each signal starts exactly one removal, and the removal is never re-entered by a second signal", () => {
    const removed: string[] = [];
    const exits: number[] = [];
    const remove = (root: string): void => {
      removed.push(root);
    };
    const handler = onStopSignal("/run", (code) => exits.push(code), remove);
    handler("SIGTERM");
    handler("SIGINT");
    expect(removed).toEqual(["/run", "/run"]);
    expect(exits).toEqual([143, 130]);
  });
});

describe("removing the run directory at the end of a run", () => {
  test("a removal that throws is reported on stderr, names no credential, and does not throw", () => {
    const writes: string[] = [];
    const stderr = spyOn(process.stderr, "write").mockImplementation(
      (chunk: string | Uint8Array) => {
        writes.push(String(chunk));
        return true;
      },
    );
    try {
      const failing = (): void => {
        throw new Error("EBUSY: resource busy or locked, rm '/runner/temp/import-image-run'");
      };
      expect(() => removeRunDirOrReport("/runner/temp/import-image-run", failing)).not.toThrow();
    } finally {
      stderr.mockRestore();
    }
    expect(writes).toEqual([
      "import-image: could not remove the run directory: EBUSY: resource busy or locked, rm '/runner/temp/import-image-run'\n",
    ]);
  });
});

describe("the run directory", () => {
  test("has the fixed name the workflow's cleanup step looks for", async () => {
    const base = await newBase();
    expect(await createRunDir(base)).toBe(`${base}/${RUN_DIR_NAME}`);
    expect(RUN_DIR_NAME).toBe("import-image-run");
  });

  test("a leftover login from an earlier run on the same machine is removed when the next run starts", async () => {
    const base = await newBase();
    await loginIn(await createRunDir(base));
    const next = await createRunDir(base);
    expect(await Bun.file(`${next}/docker/config.json`).exists()).toBe(false);
  });
});
