import { expect, test } from "bun:test";
import { bootReportState, isolatesFromScheduling } from "@/vms/state";

// spec os-agnostic-hosts (FR-002): a boot report never isolates a VM; the host's operating system is shown, not compared.
test("a boot report keeps a ready, cordoned or decommissioned VM where it is", () => {
  for (const state of ["ready", "cordoned", "draining", "maintenance", "decommissioned"] as const)
    expect(bootReportState(state)).toEqual({ ok: true, value: state });
});

test("drift and ready isolate differently from scheduling", () => {
  expect(isolatesFromScheduling("drift")).toBe(true);
  expect(isolatesFromScheduling("ready")).toBe(false);
});

test("a VM still registering receives no replicas", () => {
  expect(isolatesFromScheduling("registering")).toBe(true);
});

// Bug registering-never-ready: nothing moved a registered VM to ready, so the scheduler never placed a replica on it (found
// validating on OrbStack). Its first boot report finishes the registration.
test("a registering VM's boot report makes it ready", () => {
  expect(bootReportState("registering")).toEqual({ ok: true, value: "ready" });
});
