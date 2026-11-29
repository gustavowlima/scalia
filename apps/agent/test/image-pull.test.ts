import { expect, test } from "bun:test";
import { planOperation } from "@/exec/agent-exec";

// The agent pulls the digest reference into the VM's podman store, and nothing else: replica.start verifies the image's
// signature before it runs anything (replica-ops.ts), so the pull runs no image.
const reference = `registry.internal/app@sha256:${"b".repeat(64)}`;

test("image.pull is one podman pull of the digest reference", () => {
  expect(planOperation({ op: "image.pull", reference })).toEqual({
    files: [],
    commands: [["podman", "pull", reference]],
  });
});
