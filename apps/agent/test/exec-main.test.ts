// The agent-exec entrypoint's refusals (ADR-007): it takes no arguments, it runs only as root, and it serves the group
// agent-net belongs to. Each refusal names its cause and its fix. The root check is pure (the uid is an input).
import { expect, test } from "bun:test";
import { DEFAULT_AGENT_GROUP, groupIdOf, loadExecConfig, rootRefusal } from "@/exec-main";

test("agent-exec takes no arguments, and a bad socket path or group is refused with a fix", () => {
  const argv = loadExecConfig({}, ["--socket=/tmp/x.sock"]);
  expect(argv.ok).toBe(false);
  if (!argv.ok) expect(argv.error.cause).toContain("unexpected argument");

  const relative = loadExecConfig({ SCALIA_EXEC_SOCKET: "run/agent-exec.sock" }, []);
  expect(relative.ok).toBe(false);
  if (!relative.ok) expect(relative.error.fix).toContain("absolute path");

  const group = loadExecConfig({ SCALIA_EXEC_GROUP: "Not A Group" }, []);
  expect(group.ok).toBe(false);
  if (!group.ok) expect(group.error.cause).toContain("is not a group name");
});

test("the defaults are the socket path of the contract and the agent-net group", () => {
  const config = loadExecConfig({}, []);
  expect(config.ok).toBe(true);
  if (config.ok) {
    expect(config.value.socketPath).toBe("/run/scalia/agent-exec.sock");
    expect(config.value.group).toBe(DEFAULT_AGENT_GROUP);
  }
});

test("a process that is not root is refused: agent-exec is the root process and nothing else", () => {
  expect(rootRefusal(0)).toBeUndefined();
  const refusal = rootRefusal(501);
  expect(refusal?.cause).toBe("agent-exec must run as root, but it runs as uid 501");
  expect(refusal?.fix).toContain("scalia-agent-exec.service");
  expect(rootRefusal(undefined)?.cause).toContain("uid unknown");
});

test("the group id is read from the group file, and a missing group is undefined", () => {
  const groupFile = "root:x:0:\nscalia-agent:x:988:\n";
  expect(groupIdOf(groupFile, "scalia-agent")).toBe(988);
  expect(groupIdOf(groupFile, "missing")).toBeUndefined();
});
