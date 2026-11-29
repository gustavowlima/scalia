import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seededStore, serve } from "./support/web-rpc";

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";

let webDist = "";
beforeAll(async () => {
  webDist = await mkdtemp(join(tmpdir(), "scalia-web-"));
  await Bun.write(join(webDist, "index.html"), "<!doctype html><title>Scalia</title>");
});
afterAll(() => rm(webDist, { recursive: true, force: true }));

test("the panel is served with the strict CSP @002-web @FR-006", async () => {
  const { base, dispose } = await serve(await seededStore(), { webDist });
  try {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(CSP);
    expect(await res.text()).toContain("<title>Scalia</title>");
  } finally {
    await dispose();
  }
});

test("an app route falls back to index.html and /rpc is not shadowed @002-web @FR-006", async () => {
  const { base, dispose } = await serve(await seededStore(), { webDist });
  try {
    const page = await fetch(`${base}/projects/web`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>Scalia</title>");
    const rpc = await fetch(`${base}/rpc`, { method: "POST", body: "[]" });
    expect(rpc.status).toBe(401);
  } finally {
    await dispose();
  }
});
