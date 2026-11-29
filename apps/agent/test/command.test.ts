import { expect, test } from "bun:test";
import { Effect } from "effect";
import { onHost, runCommand } from "@/exec/agent-exec";
import { CommandRunner } from "@/exec/command";
import { Redactor } from "@/exec/redact";

// The live runner, on this host: real processes with argv arrays. `cat` echoes its stdin, so the test checks both that
// the input reaches the process and that a value the agent knows is redacted in what the runner returns.
test("the runner passes input on stdin, and redacts a value the agent knows from the output", async () => {
  const result = await onHost(
    Effect.gen(function* () {
      const redactor = yield* Redactor;
      yield* redactor.remember(["hunter22hunter22"]);
      const runner = yield* CommandRunner;
      return yield* runner.run(["cat"], "pass hunter22hunter22 end");
    }),
  );
  expect(result).toEqual({ exitCode: 0, output: "pass [REDACTED] end" });
});

test("a command that cannot start reports exit -1 and the reason", async () => {
  const result = await onHost(runCommand(["scalia-no-such-binary"]));
  expect(result.exitCode).toBe(-1);
  expect(result.output.length).toBeGreaterThan(0);
});
