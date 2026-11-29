import { fetchSession, type Session } from "@/lib/auth-http";
import { type LinkTarget, routes } from "@/lib/routes";

// The browser never holds a token (FR-003): the session lives in an HttpOnly cookie and Better Auth answers who it is.
// Signed out, and a panel that cannot be reached or cannot answer, both read as "no session" here. The refusal's cause
// and fix are not kept: the redirect to sign-in carries no refusal, and the sign-in screen does not read the session,
// so it cannot show them. The cause appears when the person submits the sign-in form (an unreachable panel answers
// "could not be reached" there). Changing this needs the redirect to carry the refusal.
export const getSession = async (): Promise<Session | null> => {
  const reply = await fetchSession();
  return reply.ok ? reply.value : null;
};

// Only same-origin paths may be a redirect target, so ?next= cannot send people to another site.
export const safeNext = (next: unknown): string =>
  typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : "/";

export const SECURITY_PATH = routes.security.to;

// FR-001 and FR-002: where a signed-in screen must send the person first, or undefined to let them in.
export const sessionRedirect = (session: Session | null, href: string): LinkTarget | undefined => {
  if (session === null) return routes.login(safeNext(href));
  if (session.user.twoFactorEnabled !== true && !href.startsWith(SECURITY_PATH)) {
    return routes.security;
  }
  return undefined;
};
