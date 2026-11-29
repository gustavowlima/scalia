import { expect, test } from "bun:test";
import { PanelRpc } from "@scalia/contracts";
import type { Role } from "@/authz/policy";
import {
  authorizeProcedure,
  PROCEDURE_RULES,
  type Principal,
  type ProcedureRule,
  type ProcedureTag,
  type Target,
} from "@/authz/procedures";

const target: Target = {
  orgId: "org-1",
  projectId: "proj-1",
  environmentId: "env-1",
  serviceId: "svc-1",
};

const orgRole = (role: Role): Principal => ({
  grants: [{ scopeType: "org", scopeId: "org-1", role }],
});

test("every procedure of the panel group has an authorization rule, and no rule is orphaned", () => {
  const groupTags = [...PanelRpc.requests.keys()].sort();
  const ruleTags = Object.keys(PROCEDURE_RULES).sort();
  // 46 v1 procedures + the spec 002-web additions, the last of which is vm.services (decisions.md L-2).
  expect(groupTags.length).toBe(60);
  expect(ruleTags).toEqual(groupTags);
});

test("a map missing a procedure is a compile error", () => {
  // @ts-expect-error an empty map does not satisfy Record<ProcedureTag, ProcedureRule>
  const incomplete: Record<ProcedureTag, ProcedureRule> = {};
  expect(Object.keys(incomplete)).toEqual([]);
});

test("a procedure with no entry is refused, never allowed", () => {
  const unknown = "not.a.procedure" as ProcedureTag;
  const decision = authorizeProcedure(unknown, orgRole("owner"), target);
  expect(decision?._tag).toBe("Forbidden");
  expect(decision?.cause).toContain("not.a.procedure");
  expect(decision?.fix.length).toBeGreaterThan(0);
});

test("a viewer is refused for deploy.start and allowed for project.list", () => {
  const viewer = orgRole("viewer");
  const refused = authorizeProcedure("deploy.start", viewer, target);
  expect(refused?._tag).toBe("Forbidden");
  expect(refused?.cause.length).toBeGreaterThan(0);
  expect(refused?.fix.length).toBeGreaterThan(0);
  expect(authorizeProcedure("project.list", viewer, target)).toBeNull();
});

test("secret.reveal needs the secret-reader or admin role", () => {
  expect(authorizeProcedure("secret.reveal", orgRole("secret-reader"), target)).toBeNull();
  expect(authorizeProcedure("secret.reveal", orgRole("admin"), target)).toBeNull();
  expect(authorizeProcedure("secret.reveal", orgRole("viewer"), target)?._tag).toBe("Forbidden");
  expect(authorizeProcedure("secret.reveal", orgRole("deployer"), target)?._tag).toBe("Forbidden");
});

test("a project grant covers only its own project", () => {
  const projectDeployer: Principal = {
    grants: [{ scopeType: "project", scopeId: "proj-1", role: "deployer" }],
  };
  expect(authorizeProcedure("deploy.start", projectDeployer, target)).toBeNull();
  const otherProject = { ...target, projectId: "proj-2" };
  expect(authorizeProcedure("deploy.start", projectDeployer, otherProject)?._tag).toBe("Forbidden");
});

test("a target without the ids its scope needs is refused", () => {
  const decision = authorizeProcedure("deploy.start", orgRole("owner"), { orgId: "org-1" });
  expect(decision?._tag).toBe("Forbidden");
  expect(decision?.cause).toContain("projectId");
});

test("a principal without any grant on the target is refused", () => {
  const stranger: Principal = { grants: [{ scopeType: "org", scopeId: "org-2", role: "owner" }] };
  expect(authorizeProcedure("project.list", stranger, target)?._tag).toBe("Forbidden");
});
