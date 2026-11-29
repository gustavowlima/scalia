import { expect, test } from "bun:test";
import { PanelRpc } from "@/panel";

// v1 procedures used by the CLI today: they must stay (FR-053, additive only).
const v1 = [
  "org.get",
  "project.list",
  "project.create",
  "env.list",
  "env.create",
  "service.get",
  "service.create",
  "service.update",
  "member.set",
  "member.remove",
  "apiToken.create",
  "apiToken.revoke",
  "deploy.start",
  "release.list",
  "deploy.rollback",
  "operation.watch",
  "secret.list",
  "secret.set",
  "secret.delete",
  "secret.reveal",
  "storage.connect",
  "storage.validate",
  "storage.list",
  "storage.remove",
  "database.create",
  "database.get",
  "database.delete",
  "database.restore",
  "restore.confirm",
  "restore.discard",
  "vm.list",
  "vm.get",
  "vm.cordon",
  "vm.uncordon",
  "vm.drain",
  "vm.maintenance",
  "vm.decommission",
  "vm.createRegistrationToken",
  "domain.add",
  "domain.verify",
  "domain.remove",
  "logs.tail",
  "logs.query",
  "metrics.query",
  "audit.query",
  "audit.export",
];

// Added by spec 002-web (contracts/panel-rpc.md).
const added = [
  "service.list",
  "domain.list",
  "database.list",
  "member.list",
  "person.findByEmail",
  "apiToken.list",
  "operation.list",
  "restore.list",
  "vm.maintenanceExit",
  "database.update",
  "database.recoveryWindow",
  "org.summary",
  "audit.page",
];

test("every v1 procedure is still defined @002-web @FR-053", () => {
  for (const tag of v1) expect(PanelRpc.requests.has(tag)).toBe(true);
});

test("the 002-web procedures are defined @002-web @FR-053", () => {
  const missing = added.filter((tag) => !PanelRpc.requests.has(tag));
  expect(missing).toEqual([]);
});
