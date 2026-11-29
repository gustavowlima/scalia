import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { EDGE_CERT_DIR } from "@scalia/contracts";
import { CADDY_ADMIN_SOCKET, CADDY_CONFIG_PATH, CADDY_CONTAINER } from "@/exec/caddy";

// The edge's Caddy runs as a Podman service (packaging/agent/quadlet/scalia-caddy.container; spec os-agnostic-hosts), and the
// directories it depends on. agent-exec writes the config and the certificate pairs on the host and drives Caddy's CLI inside the
// container, so the container must see them at the host's paths.
//
// Found on a VM with the pinned Caddy (2.11.9) and the real caddy user: a StateDirectory for scalia-caddy chowned the pair the agent
// wrote as root:caddy on every start. The directories are created by tmpfiles.d instead, which does not recurse.

const ROOT = `${import.meta.dir}/../../../packaging/agent`;
const QUADLET = readFileSync(`${ROOT}/quadlet/scalia-caddy.container`, "utf8");
// Read as empty when the file is missing, so the rule test fails on its own assertion, not on an unhandled read.
const TMPFILES_PATH = `${ROOT}/tmpfiles.d/scalia-caddy.conf`;
const TMPFILES = existsSync(TMPFILES_PATH) ? readFileSync(TMPFILES_PATH, "utf8") : "";
const INSTALL = readFileSync(`${ROOT}/install.sh`, "utf8");

const values = (name: string): ReadonlyArray<string> =>
  [...QUADLET.matchAll(new RegExp(`^${name}=(.*)$`, "gm"))].map((match) => match[1] ?? "");
const dirname = (path: string) => path.slice(0, path.lastIndexOf("/"));

test("Caddy runs from the config agent-exec writes, as the container agent-exec drives", () => {
  expect(values("ContainerName")).toEqual([CADDY_CONTAINER]);
  expect(values("Exec")).toEqual([`run --config ${CADDY_CONFIG_PATH}`]);
});

test("the config's directory is mounted, not the file, so an atomic replace of the config is seen", () => {
  const configDir = dirname(CADDY_CONFIG_PATH);
  expect(values("Volume")).toContain(`${configDir}:${configDir}:ro`);
  expect(values("Volume").some((volume) => volume.startsWith(`${CADDY_CONFIG_PATH}:`))).toBe(false);
});

test("the certificate pairs and the admin socket are at the host's paths inside the container", () => {
  const certificates = dirname(EDGE_CERT_DIR);
  expect(values("Volume")).toContain(`${certificates}:${certificates}:ro`);
  const socketDir = dirname(CADDY_ADMIN_SOCKET);
  expect(values("Volume")).toContain(`${socketDir}:${socketDir}`);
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

test("the installer ships the agent's tmpfiles.d rules", () => {
  expect(INSTALL).toContain("tmpfiles.d");
});
