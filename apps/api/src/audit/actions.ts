import { defineAuditAction } from "evlog";

// Wire names are stored in the audit log: renaming one is a breaking change for every reader of the trail.
export const memberRemove = defineAuditAction("member.remove");
export const apiTokenCreate = defineAuditAction("apiToken.create");
export const apiTokenRevoke = defineAuditAction("apiToken.revoke");
export const deployStart = defineAuditAction("deploy.start");
export const deployRollback = defineAuditAction("deploy.rollback");
export const secretReveal = defineAuditAction("secret.reveal");
export const vmDrain = defineAuditAction("vm.drain");
export const vmDecommission = defineAuditAction("vm.decommission");
export const databaseRestore = defineAuditAction("database.restore");
export const domainAdd = defineAuditAction("domain.add");
export const projectCreate = defineAuditAction("project.create");
export const envCreate = defineAuditAction("env.create");
export const serviceCreate = defineAuditAction("service.create");
export const vmRegistrationTokenCreate = defineAuditAction("vm.createRegistrationToken");

export const panelAuditActions = {
  memberRemove,
  apiTokenCreate,
  apiTokenRevoke,
  deployStart,
  deployRollback,
  secretReveal,
  vmDrain,
  vmDecommission,
  databaseRestore,
  domainAdd,
  projectCreate,
  envCreate,
  serviceCreate,
  vmRegistrationTokenCreate,
} as const;

// Each factory is DefinedAuditAction<name, {}>: call it with { actor, target?, outcome?, reason? } and it returns the AuditInput that audit() takes.
export type PanelAuditAction = (typeof panelAuditActions)[keyof typeof panelAuditActions];
