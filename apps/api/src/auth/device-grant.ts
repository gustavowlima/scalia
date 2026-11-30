// The CLI sign-in request (T049, FR-020). Better Auth's device flow stores each request in device_code. This grant adds
// two fields to that row: the device name the CLI sends (device_name, optional) and the time the request arrived. The
// verification response returns both to the person the code belongs to. The grant authorises nothing new: the client id
// is the one the request carries, and a request without one is refused as before ("client_id is required").
// A person with no role in any organization cannot approve a code (S02): the session the CLI would get could do nothing,
// and an approved code is a credential. The approve route refuses it, and the verification says so up front.
import type { DeviceVerification } from "@scalia/contracts";
import type { GenericEndpointContext } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import type { DeviceAuthorizationGrant } from "better-auth/plugins";
import { deviceAuthorization } from "better-auth/plugins";
import { Predicate } from "effect";
import { z } from "zod";

// zod is the schema library Better Auth reads; the device name is 1 to 80 characters, as the contract states.
const requestFields = { device_name: z.string().trim().min(1).max(80).optional() };

export const NO_ORGANIZATION = {
  cause: "this account has no role in any organization, so it cannot sign in the CLI",
  fix: "Ask an owner of your organization to invite you, then run scalia login again",
} as const;

// The signed-in person's membership count, or undefined without a session (the device routes refuse that themselves).
const membershipsOf = async (ctx: GenericEndpointContext): Promise<number | undefined> => {
  const session = await getSessionFromCtx(ctx);
  if (session === null) return undefined;
  return ctx.context.adapter.count({
    model: "member",
    where: [{ field: "userId", value: session.user.id }],
  });
};

// organizationAccess is filled here because getVerificationContext reads only the code's row, not the person's roles.
const deviceGrant: DeviceAuthorizationGrant<
  typeof requestFields,
  Omit<DeviceVerification, "organizationAccess">
> = {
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
  getVerificationContext: (record) => ({
    deviceName: typeof record.deviceName === "string" ? record.deviceName : null,
    requestedAt: record.requestedAt instanceof Date ? record.requestedAt.toISOString() : null,
  }),
};

// The approve route, refusing first a person with no organization. The check runs inside the endpoint, not in a before
// hook: the bearer plugin's session (the CLI's and the tests' token) reaches an endpoint, but not another plugin's hook.
const approveWithOrganization = (
  approve: ReturnType<typeof deviceAuthorization>["endpoints"]["deviceApprove"],
) =>
  createAuthEndpoint("/device/approve", approve.options, async (ctx) => {
    if ((await membershipsOf(ctx)) === 0) {
      throw new APIError("FORBIDDEN", {
        code: "NO_ORGANIZATION",
        message: NO_ORGANIZATION.cause,
        error: "access_denied",
        error_description: `${NO_ORGANIZATION.cause}. ${NO_ORGANIZATION.fix}`,
      });
    }
    // The same request, with the session the bearer plugin resolved (ctx.headers) and the auth context.
    return approve({ body: ctx.body, headers: ctx.headers, context: ctx.context });
  });

export const deviceAuthorizationPlugin = () => {
  const plugin = deviceAuthorization({ verificationUri: "/device", grant: deviceGrant });
  return {
    ...plugin,
    endpoints: {
      ...plugin.endpoints,
      deviceApprove: approveWithOrganization(plugin.endpoints.deviceApprove),
    },
    hooks: {
      after: [
        {
          matcher: (ctx: { path?: string }) => ctx.path === "/device",
          handler: createAuthMiddleware(async (ctx) => {
            // Only the owner's answer carries the request details (deviceName); the access flag goes with them.
            const returned = ctx.context.returned;
            if (!Predicate.isObject(returned) || !("deviceName" in returned)) return;
            const memberships = await membershipsOf(ctx);
            ctx.context.returned = { ...returned, organizationAccess: memberships !== 0 };
          }),
        },
      ],
    },
  };
};
