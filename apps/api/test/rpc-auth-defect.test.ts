import { expect, test } from "bun:test";
import { createInMemoryStore } from "@/rpc/store";
import { serve } from "./support/web-rpc";

// Debt row (error-leak review): the /rpc authentication middleware runs outside the RPC defect guard, so a defect there is an
// HTTP response, and its body had not been checked. An authenticator that dies with a host in its message must not put that text
// in the response.
test("a defect in the /rpc authentication does not put its message in the HTTP response", async () => {
  let called = false;
  const dying = {
    authenticate: async () => {
      called = true;
      throw new Error("connection to db.internal:5432 refused for user scalia");
    },
  };
  const { url, dispose } = await serve(createInMemoryStore(), { authenticator: dying });
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${"a".repeat(64)}`,
      },
      body: JSON.stringify({ _tag: "Request", id: "1", tag: "org.list", payload: {}, headers: [] }),
    });
    const body = await response.text();
    expect(called).toBe(true);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(body).not.toContain("db.internal");
    expect(body).not.toContain("scalia");
  } finally {
    await dispose();
  }
});
