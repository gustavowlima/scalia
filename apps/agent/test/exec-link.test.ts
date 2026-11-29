// agent-net's link to agent-exec over the real exec socket (ADR-007): a request from agent-net runs the operation on the
// exec side, a refusal comes back with its cause and fix, and a line that is not a request is refused without a command.
import { expect, test } from "bun:test";
import { Effect, Schedule } from "effect";
import { ExecLinkError, ExecSocketUnreachable, makeExecLink, retryingLink } from "@/net/exec-link";
import { withExecServer } from "./support/exec-server";

// A socket path that does not exist: every call finds it unreachable.
const MISSING_SOCKET = "/tmp/scalia-no-such-dir/agent-exec.sock";

test("a socket that is not there is retried, then reported with its path and the fix", async () => {
  const link = retryingLink(makeExecLink(MISSING_SOCKET), Schedule.recurs(2));
  const error = await Effect.runPromise(link.replicas().pipe(Effect.flip));
  expect(error).toBeInstanceOf(ExecSocketUnreachable);
  expect(error.cause).toContain(MISSING_SOCKET);
  expect(error.fix).toContain("scalia-agent-exec.service");
}, 10000);

test("a refusal from agent-exec is not retried: the operation runs once", async () => {
  await withExecServer(
    { answer: () => ({ exitCode: 5, output: "unit not found" }) },
    async ({ link, calls }) => {
      const error = await Effect.runPromise(
        retryingLink(link, Schedule.recurs(3))
          .operation({ op: "service.start", unit: "web-1" })
          .pipe(Effect.flip),
      );
      expect(error).toBeInstanceOf(ExecLinkError);
      expect(error).not.toBeInstanceOf(ExecSocketUnreachable);
      expect(calls).toEqual([["systemctl", "start", "web-1.service"]]);
    },
  );
}, 10000);

test("a request from agent-net runs the operation in agent-exec", async () => {
  await withExecServer({}, async ({ link, calls }) => {
    await Effect.runPromise(link.operation({ op: "service.start", unit: "web-1" }));
    expect(calls).toEqual([["systemctl", "start", "web-1.service"]]);
  });
}, 10000);

test("agent-exec's refusal reaches agent-net with its cause and fix", async () => {
  await withExecServer(
    { answer: () => ({ exitCode: 5, output: "unit not found" }) },
    async ({ link }) => {
      const error = await Effect.runPromise(
        link.operation({ op: "service.start", unit: "web-1" }).pipe(Effect.flip),
      );
      expect(error).toBeInstanceOf(ExecLinkError);
      expect(error.cause).toBe("systemctl exited 5: unit not found");
      expect(error.fix.length).toBeGreaterThan(0);
    },
  );
}, 10000);

// The refusal crosses the socket redacted: agent-exec removes the secret shapes before it answers.
test("a refusal that names a secret reaches agent-net redacted", async () => {
  const AWS_KEY = "AKIAABCDEFGHIJKLMNOP";
  await withExecServer(
    { answer: () => ({ exitCode: 1, output: `unit failed with key ${AWS_KEY}` }) },
    async ({ link }) => {
      const error = await Effect.runPromise(
        link.operation({ op: "service.start", unit: "web-1" }).pipe(Effect.flip),
      );
      expect(error.cause).toContain("[REDACTED]");
      expect(error.cause).not.toContain(AWS_KEY);
    },
  );
}, 10000);
