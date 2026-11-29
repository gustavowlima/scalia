import { expect, test } from "bun:test";
import { planOperation } from "@/exec/agent-exec";

// The probe is one request from the VM to the replica on its pair bridge: exit 0 when the path answers with a success status.
test("replica.health is one curl of the replica's health URL, with a short limit", () => {
  expect(
    planOperation({
      op: "replica.health",
      replicaId: "web-1",
      address: "10.96.0.34",
      port: 8080,
      path: "/healthz",
    }),
  ).toEqual({
    files: [],
    commands: [
      ["curl", "-fsS", "--max-time", "5", "-o", "/dev/null", "http://10.96.0.34:8080/healthz"],
    ],
  });
});
