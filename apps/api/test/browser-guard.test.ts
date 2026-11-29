import { expect, test } from "bun:test";
import { mockAudit } from "evlog";
import { PANEL_ORIGIN, seededStore, serve } from "./support/web-rpc";

// Mutations from a browser must carry the anti-CSRF header and the panel origin (D-7, FR-004).
const post = (url: string, headers: Record<string, string>) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer tok-owner", ...headers },
    body: "[]",
  });

test("a request from a foreign Origin is refused and the denial recorded @002-web @FR-004 @SC-004", async () => {
  const { url, dispose } = await serve(await seededStore());
  const captured = mockAudit();
  try {
    const res = await post(url, { origin: "https://evil.example", "x-scalia-csrf": "1" });
    expect(res.status).toBe(403);
    captured.assertAudit({ outcome: "denied" });
  } finally {
    captured.restore();
    await dispose();
  }
});

test("a browser request without the anti-CSRF header is refused @002-web @FR-004 @SC-004", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const res = await post(url, { origin: PANEL_ORIGIN });
    expect(res.status).toBe(403);
  } finally {
    await dispose();
  }
});

test("a browser request with the header and the panel origin passes @002-web @FR-004", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    const res = await post(url, { origin: PANEL_ORIGIN, "x-scalia-csrf": "1" });
    expect(res.status).toBe(200);
  } finally {
    await dispose();
  }
});

test("the CLI (no Origin, bearer token) is not affected @002-web @FR-004", async () => {
  const { url, dispose } = await serve(await seededStore());
  try {
    expect((await post(url, {})).status).toBe(200);
  } finally {
    await dispose();
  }
});
