import { defineAuditAction } from "evlog";

// Wire names are stored in the audit log: renaming one is a breaking change for every reader of the trail.
export const memberSet = defineAuditAction("member.set");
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
// Spec 003 (FR-009): one event per changed platform value of a service. Detail: the field and the previous and new value.
export const platformValueSet = defineAuditAction("platform.value.set");
export const serviceUpdate = defineAuditAction("service.update");
export const vmRegistrationTokenCreate = defineAuditAction("vm.createRegistrationToken");

export const panelAuditActions = {
  memberSet,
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
  serviceUpdate,
  platformValueSet,
  vmRegistrationTokenCreate,
} as const;

// Each factory is DefinedAuditAction<name, {}>: call it with { actor, target?, outcome?, reason? } and it returns the AuditInput that audit() takes.
export type PanelAuditAction = (typeof panelAuditActions)[keyof typeof panelAuditActions];

// Actions recorded by the RPC handlers for procedures outside panelAuditActions. Names are stored in the trail: renaming one is breaking.
export const localAuditActions = {
  secretSet: defineAuditAction("secret.set"),
  secretDelete: defineAuditAction("secret.delete"),
  storageConnect: defineAuditAction("storage.connect"),
  storageRemove: defineAuditAction("storage.remove"),
  databaseCreate: defineAuditAction("database.create"),
  databaseUpdate: defineAuditAction("database.update"),
  databaseDelete: defineAuditAction("database.delete"),
  restoreConfirm: defineAuditAction("restore.confirm"),
  restoreDiscard: defineAuditAction("restore.discard"),
  domainVerify: defineAuditAction("domain.verify"),
  domainRemove: defineAuditAction("domain.remove"),
  vmCordon: defineAuditAction("vm.cordon"),
  vmUncordon: defineAuditAction("vm.uncordon"),
  vmMaintenance: defineAuditAction("vm.maintenance"),
  auditQuery: defineAuditAction("audit.query"),
  auditExport: defineAuditAction("audit.export"),
} as const;
