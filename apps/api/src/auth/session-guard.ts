// Keeps session tokens away from the browser (FR-003, D-7). The cookie is the browser's only credential: Better Auth
// returns the token in JSON (get-session, sign-in, list-sessions) and in a set-auth-token header. This plugin removes
// both for browser requests, which carry Sec-Fetch-Site (a browser sends it on every request; the CLI and scripts do
// not). A bearer client keeps its token. Revocation then takes a session id, which the browser can see.
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, createAuthMiddleware, sessionMiddleware } from "better-auth/api";

// Drops the token from an object, from the session inside it, and from each element of a list.
const withoutToken = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutToken);
  if (typeof value !== "object" || value === null) return value;
  const { token: _token, session, ...rest } = value as Record<string, unknown>;
  return session === undefined ? rest : { ...rest, session: withoutToken(session) };
};

export const sessionGuard = () =>
  ({
    id: "session-guard",
    endpoints: {
      // POST /session-guard/revoke-by-id with { sessionId }. Only a session of the caller can be revoked.
      revokeSessionById: createAuthEndpoint(
        "/session-guard/revoke-by-id",
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          // The JSON body is parsed by better-call; its shape is checked here because no schema is declared.
          const body = ctx.body as { sessionId?: unknown } | undefined;
          if (typeof body?.sessionId !== "string" || body.sessionId === "") {
            throw ctx.error("BAD_REQUEST", { message: "sessionId is required" });
          }
          const userId = ctx.context.session.user.id;
          const sessions = await ctx.context.internalAdapter.listSessions(userId);
          const target = sessions.find((session) => session.id === body.sessionId);
          if (target === undefined) throw ctx.error("NOT_FOUND", { message: "session not found" });
          await ctx.context.internalAdapter.deleteSession(target.token);
          return ctx.json({ revoked: true });
        },
      ),
    },
    hooks: {
      after: [
        {
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            // Only the browser's copy is stripped: the CLI and scripts send no Sec-Fetch-Site and keep their token.
            if (typeof ctx.headers?.get("sec-fetch-site") !== "string") return;
            ctx.context.responseHeaders?.delete("set-auth-token");
            const returned = ctx.context.returned;
            if (typeof returned !== "object" || returned === null) return;
            // Responses that are Response objects (HTML, redirects) are not JSON bodies and are left alone.
            if (returned instanceof Response) return;
            ctx.context.returned = withoutToken(returned);
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;
