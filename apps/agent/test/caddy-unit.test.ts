import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { EDGE_CERT_DIR } from "@scalia/contracts";

// The edge unit (images/bootc/app/config/systemd/scalia-caddy.service) and the directories it depends on.
//
// Two defects, both found on a VM with the pinned Caddy (2.11.9) and the real caddy user:
// - ExecStart named ${CREDENTIALS_DIRECTORY}, which systemd does not expand in ExecStart: Caddy read /config.json and
//   restarted forever. The credential directory is the specifier %d.
// - StateDirectory=scalia-caddy runs a recursive chown on every start, so the certificate pair the agent wrote as
//   root:caddy became caddy:caddy. The directories are created by tmpfiles.d instead, which does not recurse.

const ROOT = `${import.meta.dir}/../../../images/bootc`;
const UNIT = readFileSync(`${ROOT}/app/config/systemd/scalia-caddy.service`, "utf8");
// Read as empty when the file is missing, so the rule test fails on its own assertion, not on an unhandled read.
const TMPFILES_PATH = `${ROOT}/app/config/tmpfiles.d/scalia-caddy.conf`;
const TMPFILES = existsSync(TMPFILES_PATH) ? readFileSync(TMPFILES_PATH, "utf8") : "";
const CONTAINERFILE = readFileSync(`${ROOT}/app/Containerfile`, "utf8");

const directive = (name: string): string | undefined =>
  UNIT.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1];

test("ExecStart reads the Caddy config from the credential directory through the %d specifier", () => {
  const execStart = directive("ExecStart");
  expect(execStart).toBe("/usr/bin/caddy run --config %d/config.json --environ");
  expect(UNIT).not.toContain(`$` + `{CREDENTIALS_DIRECTORY}`);
});

test("the edge unit has no StateDirectory for scalia-caddy, so systemd never chowns the certificate pair", () => {
  const stateDirectories = [...UNIT.matchAll(/^StateDirectory=(.*)$/gm)].map((match) => match[1]);
  expect(stateDirectories).not.toContain("scalia-caddy");
  expect(directive("User")).toBe("caddy");
  expect(directive("Group")).toBe("caddy");
});

test("tmpfiles.d creates the parent of EDGE_CERT_DIR and the pair's directory as root:caddy 0750", () => {
  expect(EDGE_CERT_DIR.startsWith("/var/lib/scalia-caddy/")).toBe(true);
  const rules = TMPFILES.split("\n").filter(
    (line) => line.trim() !== "" && !line.trimStart().startsWith("#"),
  );
  const rule = (path: string) => rules.find((line) => line.trim().split(/\s+/)[1] === path);
  expect(rule("/var/lib/scalia-caddy")?.trim().split(/\s+/).slice(0, 5)).toEqual([
    "d",
    "/var/lib/scalia-caddy",
    "0750",
    "root",
    "caddy",
  ]);
  expect(rule(EDGE_CERT_DIR)?.trim().split(/\s+/).slice(0, 5)).toEqual([
    "d",
    EDGE_CERT_DIR,
    "0750",
    "root",
    "caddy",
  ]);
});

test("the app image ships the edge tmpfiles.d rule", () => {
  expect(CONTAINERFILE).toContain("COPY images/bootc/app/config/tmpfiles.d/ /usr/lib/tmpfiles.d/");
});
