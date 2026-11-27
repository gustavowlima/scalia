import { expect, test } from "bun:test";
import { Schema } from "effect";
import { classLimits, ResourceClassName, type ResourceClassRefused } from "@/resource-classes";

// Returns the refusal, failing the test when the outcome was accepted.
const refusalOf = (outcome: ReturnType<typeof classLimits>): ResourceClassRefused => {
  if (outcome.ok) throw new Error("expected a refusal, got an accepted outcome");
  return outcome.error;
};

test("every named class maps to its proposed size", () => {
  expect(classLimits("nano")).toEqual({ ok: true, value: { cpuMillicores: 250, memoryMb: 128 } });
  expect(classLimits("micro")).toEqual({ ok: true, value: { cpuMillicores: 250, memoryMb: 256 } });
  expect(classLimits("small")).toEqual({ ok: true, value: { cpuMillicores: 500, memoryMb: 512 } });
  expect(classLimits("medium")).toEqual({
    ok: true,
    value: { cpuMillicores: 1000, memoryMb: 1024 },
  });
  expect(classLimits("large")).toEqual({
    ok: true,
    value: { cpuMillicores: 4000, memoryMb: 8192 },
  });
});

test("custom accepts values inside the bounds, including both edges", () => {
  expect(classLimits("custom", { cpuMillicores: 750, memoryMb: 640 })).toEqual({
    ok: true,
    value: { cpuMillicores: 750, memoryMb: 640 },
  });
  expect(classLimits("custom", { cpuMillicores: 100, memoryMb: 128 }).ok).toBe(true);
  expect(classLimits("custom", { cpuMillicores: 4000, memoryMb: 8192 }).ok).toBe(true);
});

test("custom refuses values outside the bounds, with cause and fix", () => {
  const tooMuchCpu = refusalOf(classLimits("custom", { cpuMillicores: 4001, memoryMb: 512 }));
  expect(tooMuchCpu._tag).toBe("ResourceClassRefused");
  expect(tooMuchCpu.field).toBe("cpuMillicores");
  expect(tooMuchCpu.cause).toContain("4001");
  expect(tooMuchCpu.fix).toContain("100");

  const tooLittleMemory = refusalOf(classLimits("custom", { cpuMillicores: 500, memoryMb: 127 }));
  expect(tooLittleMemory.field).toBe("memoryMb");
  expect(tooLittleMemory.cause).toContain("127");
  expect(tooLittleMemory.fix).toContain("8192");

  expect(refusalOf(classLimits("custom", { cpuMillicores: 99.5, memoryMb: 512 })).field).toBe(
    "cpuMillicores",
  );
});

test("custom without numbers is refused, with cause and fix", () => {
  const missing = refusalOf(classLimits("custom"));
  expect(missing.field).toBe("resourceClass");
  expect(missing.cause).toContain("custom");
  expect(missing.fix.length).toBeGreaterThan(0);
});

test("the name schema accepts the six owner-decided names only", () => {
  for (const name of ["nano", "micro", "small", "medium", "large", "custom"]) {
    expect(Schema.is(ResourceClassName)(name)).toBe(true);
  }
  expect(Schema.is(ResourceClassName)("default")).toBe(false);
  expect(Schema.is(ResourceClassName)("Big Box")).toBe(false);
});
