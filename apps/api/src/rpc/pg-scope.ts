// The scope names between the store and the schema (split out of pg-store.ts, which is over the file-size limit): the store
// names the organization scope "org", the schema "organization". Only secrets carry a service scope (pg-store.ts
// secretScopeType); members, service rows and API tokens never do, so a service here is a bug and throws.
import type { Scope } from "@/rpc/store";

export const dbScopeType = (scopeType: Scope["scopeType"]): "organization" | "project" => {
  if (scopeType === "service") throw new Error("only secrets can be scoped to a service");
  return scopeType === "org" ? "organization" : "project";
};

export const storeScopeType = (
  scopeType: "organization" | "project" | "service",
): Scope["scopeType"] => (scopeType === "organization" ? "org" : scopeType);
