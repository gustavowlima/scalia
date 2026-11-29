import { expect, test } from "bun:test";

// Bug exec-mount-namespace: agent-exec's unit had PrivateTmp and ProtectHome, which give the service its own mount namespace,
// made when it starts. containers/storage keeps its graph root a private mount, so the rootfs of a container started after
// agent-exec never reached that namespace, and `podman exec` (pg_isready, pgBackRest) failed with "unable to find user
// root". On OrbStack every db.create failed at its readiness step. The unit must not create a mount namespace.
const UNIT = `${import.meta.dir}/../../../images/bootc/app/config/systemd/scalia-agent-exec.service`;
const NAMESPACING = [
  "PrivateTmp",
  "ProtectHome",
  "ProtectSystem",
  "PrivateMounts",
  "PrivateDevices",
  "ReadOnlyPaths",
  "ReadWritePaths",
  "InaccessiblePaths",
  "TemporaryFileSystem",
  "BindPaths",
];

test("agent-exec's unit creates no mount namespace, so it sees the containers started after it", async () => {
  const unit = await Bun.file(UNIT).text();
  const set = unit
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .map((line) => line.split("=")[0]?.trim())
    .filter((key): key is string => key !== undefined && NAMESPACING.includes(key));
  expect(set).toEqual([]);
});
