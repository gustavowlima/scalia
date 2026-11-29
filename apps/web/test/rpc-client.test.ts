import { afterEach, expect, test } from "bun:test";
import { call, capText } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";

// The panel's 401 names its cause and fix. The screen shows them capped, and shows the fixed text when the body is not
// a refusal. The fetch is replaced for each test and restored after it.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const answerWith401 = (body: string) => {
  globalThis.fetch = (async () =>
    new Response(body, {
      status: 401,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
};

const failureOf = async () => {
  try {
    await call((panel) => panel["org.get"]({ orgId: "o1" }));
  } catch (error) {
    return error;
  }
  throw new Error("the call did not fail");
};

test("a 1000-character cause from the panel is shown capped at a word boundary @002-web @FR-010", async () => {
  const cause = "word ".repeat(200).trim();
  answerWith401(JSON.stringify({ _tag: "Unauthenticated", cause, fix: "Sign in again." }));
  const ui = toUiError(await failureOf());
  expect(ui.tag).toBe("Unauthenticated");
  expect(ui.cause.length).toBeLessThanOrEqual(200);
  expect(ui.cause.endsWith("…")).toBe(true);
  expect(ui.cause.startsWith("word word")).toBe(true);
  expect(ui.fix).toBe("Sign in again.");
});

test("a 401 body that is not a refusal keeps the fixed 401 text @002-web @FR-010", async () => {
  answerWith401("<html>not json</html>");
  const ui = toUiError(await failureOf());
  expect(ui.tag).toBe("Unauthenticated");
  expect(ui.cause).toBe("Your session has ended.");
  expect(ui.fix).toBe("Sign in again.");
});

test("capText keeps a short text as it is and cuts a long one at a word, with an ellipsis", () => {
  expect(capText("short")).toBe("short");
  const cut = capText("alpha ".repeat(100));
  expect(cut.length).toBeLessThanOrEqual(200);
  expect(cut.endsWith(" …")).toBe(false);
  expect(cut.endsWith("alpha…")).toBe(true);
});
