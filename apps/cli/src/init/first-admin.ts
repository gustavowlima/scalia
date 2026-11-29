// Creates the first administrator (T021) by running the panel's own step, apps/api/src/cli/first-admin.ts (panel-step.ts).
// The password goes in on stdin. The step reads the database and auth settings from the environment, as the panel does.
import { type FirstAdminRequest, FirstAdminResult } from "@scalia/contracts";
import { panelStepCommand, runPanelStep } from "@/init/panel-step";

const ADMIN_STEP = {
  command: panelStepCommand("first-admin"),
  what: "first administrator",
  unreported:
    "Check the panel database for an owner of the organization, then run scalia init again only if none exists",
};

export const createFirstAdminProcess = (request: FirstAdminRequest) =>
  runPanelStep(ADMIN_STEP, request, FirstAdminResult);
