import { expect, test } from "bun:test";
import { readPlatform } from "@/deploy/platform-values";
import { pairBridgeName } from "@/network/pair-bridge";

// spec 003: FR-006 (missing values are named), FR-008 (no value is ever invented), FR-003 (the network is the pair).

const complete = {
  envId: "env-1",
  command: ["node", "server.js"],
  runUser: 10001,
  pidsLimit: 256,
};
const release = { imageRepository: "registry.example/app" };

test("a service with no values lists all four fields", () => {
  const reading = readPlatform({ envId: "env-1" }, {});
  expect(reading.ok).toBe(false);
  if (!reading.ok) {
    expect(reading.missing).toEqual(["imageRepository", "command", "runUser", "pidsLimit"]);
    expect(reading.noEnvironment).toBe(false);
  }
});

test("a release without repository is named, and the service values are still checked", () => {
  const reading = readPlatform(complete, {});
  expect(reading.ok).toBe(false);
  if (!reading.ok) expect(reading.missing).toEqual(["imageRepository"]);
});

test("a null-like field stays missing: the reader never returns a default", () => {
  // Calling the reader again does not fill anything in (FR-008, SC-003).
  const partial = { envId: "env-1", command: ["node"] };
  for (let i = 0; i < 3; i++) {
    const reading = readPlatform(partial, release);
    expect(reading.ok).toBe(false);
    if (!reading.ok) expect(reading.missing).toEqual(["runUser", "pidsLimit"]);
  }
});

test("an empty command is missing, not an empty argv", () => {
  const reading = readPlatform({ ...complete, command: [] }, release);
  expect(reading.ok).toBe(false);
  if (!reading.ok) expect(reading.missing).toEqual(["command"]);
});

test("a service with no environment cannot be placed, and says so separately", () => {
  // Built without envId: under exactOptionalPropertyTypes an absent field is not the same as an undefined one.
  const reading = readPlatform(
    { command: complete.command, runUser: complete.runUser, pidsLimit: complete.pidsLimit },
    release,
  );
  expect(reading.ok).toBe(false);
  if (!reading.ok) {
    expect(reading.missing).toEqual([]);
    expect(reading.noEnvironment).toBe(true);
  }
});

test("a complete record gives the values, with the network of the pair", () => {
  const reading = readPlatform(complete, release);
  expect(reading.ok).toBe(true);
  if (reading.ok) {
    expect(reading.values).toEqual({
      repository: "registry.example/app",
      command: ["node", "server.js"],
      network: pairBridgeName("env-1"),
      uid: 10001,
      pidsLimit: 256,
    });
  }
});
