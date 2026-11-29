import { expect, test } from "bun:test";
import { Exit } from "effect";
import { callAs, failureTag, seededStore, serve } from "./support/web-rpc";

// T033 audit (2026-11-29): org.get answered NotImplemented. It reads the organization's name and slug for a member.
const withOrg = async () => {
  const store = await seededStore();
  await store.orgs.put({ id: "org_acme", name: "Acme", slug: "acme" });
  return store;
};

test("a member reads the organization's name and slug", async () => {
  const { url, dispose } = await serve(await withOrg());
  try {
    const exit = await callAs(url, "tok-viewer", "org.get", { orgId: "org_acme" });
    expect(failureTag(exit)).toBeUndefined();
    expect(Exit.isSuccess(exit) ? exit.value : undefined).toEqual({
      id: "org_acme",
      name: "Acme",
      slug: "acme",
    });
  } finally {
    await dispose();
  }
});

test("a member of another organization is refused", async () => {
  const { url, dispose } = await serve(await withOrg());
  try {
    const exit = await callAs(url, "tok-other", "org.get", { orgId: "org_acme" });
    expect(failureTag(exit)).toBe("Forbidden");
  } finally {
    await dispose();
  }
});
