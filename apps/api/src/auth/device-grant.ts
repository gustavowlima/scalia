// The CLI sign-in request (T049, FR-020). Better Auth's device flow stores each request in device_code. This grant adds
// two fields to that row: the device name the CLI sends (device_name, optional) and the time the request arrived. The
// verification response returns both to the person the code belongs to. The grant authorises nothing new: the client id
// is the one the request carries, and a request without one is refused as before ("client_id is required").
import type { DeviceVerification } from "@scalia/contracts";
import type { DeviceAuthorizationGrant } from "better-auth/plugins";
import { deviceAuthorization } from "better-auth/plugins";
import { z } from "zod";

// zod is the schema library Better Auth reads; the device name is 1 to 80 characters, as the contract states.
const requestFields = { device_name: z.string().trim().min(1).max(80).optional() };

const deviceGrant: DeviceAuthorizationGrant<typeof requestFields> = {
  requestSchemaFields: requestFields,
  deviceCodeSchemaFields: {
    deviceName: { type: "string", required: false, input: false },
    requestedAt: { type: "date", required: false, input: false },
  },
  // An empty client id is refused by the flow itself ("client_id is required"), as the standard flow does.
  authorizeRequest: ({ request }) => ({
    clientId: request.client_id ?? "",
    deviceCodeFields: { deviceName: request.device_name ?? null, requestedAt: new Date() },
  }),
  // Our codes redeem as sessions, as the standard flow does: there is no grant-only refusal to add.
  assertSessionRedemption: () => {},
  getVerificationContext: (record): DeviceVerification => ({
    deviceName: typeof record.deviceName === "string" ? record.deviceName : null,
    requestedAt: record.requestedAt instanceof Date ? record.requestedAt.toISOString() : null,
  }),
};

export const deviceAuthorizationPlugin = () =>
  deviceAuthorization({ verificationUri: "/device", grant: deviceGrant });
