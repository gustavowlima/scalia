// The device sign-in screen's calls (RF-02): the CLI shows a code, this page approves it for the signed-in person.
// The HTTP and the refusal wording live in lib/auth-http; this module says what each answer means on the device screen.
import type { DeviceVerification } from "@scalia/contracts";
import { deviceDecision, deviceStatus, type Refusal } from "@/lib/auth-http";

export const MISSING_CODE: Refusal = {
  cause: "No sign-in code came with this link.",
  fix: "Open the link the CLI printed, or run scalia login to get a new one.",
};

// S02: the person has no role in any organization, so the panel refuses to approve the code (device-grant.ts on the API).
export const NO_ORGANIZATION: Refusal = {
  cause: "Your account has no role in any organization, so it cannot sign in the CLI.",
  fix: "Ask an owner of your organization to invite you, then run scalia login again.",
};

// The request details come only when the signed-in person owns the code (the panel answers without them otherwise).
export type DeviceStatus =
  | { readonly kind: "pending"; readonly request?: DeviceVerification | undefined }
  | { readonly kind: "refused"; readonly refusal: Refusal };

// GET /api/auth/device?user_code=… : checks the code and claims it for this session.
export const checkDeviceCode = async (userCode: string): Promise<DeviceStatus> => {
  const reply = await deviceStatus(userCode);
  return reply.ok
    ? { kind: "pending", request: reply.value.request }
    : { kind: "refused", refusal: reply.refusal };
};

// POST /api/auth/device/approve | deny with { userCode }. Resolves to the refusal, or undefined when it went through.
export const decideDevice = async (
  userCode: string,
  decision: "approve" | "deny",
): Promise<Refusal | undefined> => {
  const reply = await deviceDecision(userCode, decision);
  return reply.ok ? undefined : reply.refusal;
};
