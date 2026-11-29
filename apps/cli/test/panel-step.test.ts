import { expect, test } from "bun:test";
import { panelStepCommand } from "@/init/panel-step";

// spec control-install: an installed control node has no source tree, so scalia init runs the step binaries built beside the
// panel; a checkout runs the source with bun.
test("an init step runs the installed binary when SCALIA_INIT_STEPS_DIR is set, else the source with bun", () => {
  expect(panelStepCommand("first-admin", "/usr/libexec/scalia")).toEqual([
    "/usr/libexec/scalia/scalia-init-first-admin",
  ]);
  const [runtime, script] = panelStepCommand("agent-ca", undefined);
  expect(runtime).toBe(process.execPath);
  expect(script?.endsWith("/apps/api/src/cli/agent-ca.ts")).toBe(true);
});
