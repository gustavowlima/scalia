// The panel shows one organization in phase 1 (D-12, spec 002-web Assumptions). A session made by a person who belongs
// to exactly one organization is bound to it at creation, so the web knows which organization to read. A person in
// several organizations gets no active one: the selector is out of phase 1 and the web says so.
import { eq } from "drizzle-orm";
import type { AuthDb } from "@/auth";
import * as schema from "@/db/schema";

export const bindSingleOrganization = (db: AuthDb) => ({
  session: {
    create: {
      before: async (session: { userId: string }) => {
        const memberships = await db
          .select({ organizationId: schema.member.organizationId })
          .from(schema.member)
          .where(eq(schema.member.userId, session.userId));
        const only = memberships.length === 1 ? memberships[0] : undefined;
        if (only === undefined) return;
        return { data: { ...session, activeOrganizationId: only.organizationId } };
      },
    },
  },
});
