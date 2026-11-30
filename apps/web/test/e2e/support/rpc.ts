// One panel procedure from the test runner, with the browser's session cookie: the same /rpc route, the same
// anti-CSRF header and origin the web app sends (src/rpc/client.ts), in the Effect RPC JSON protocol. For data the
// screens cannot make on their own yet (an organization secret, a preview environment).
import type { Page } from "@playwright/test";
import { BASE_URL } from "./stack";

type Exit =
  | { readonly _tag: "Success"; readonly value: unknown }
  | { readonly _tag: "Failure"; readonly cause: unknown };
type Message = { readonly _tag: string; readonly exit?: Exit };

export async function rpc(page: Page, tag: string, payload: Record<string, unknown>) {
  const response = await page.request.post(`${BASE_URL}/rpc`, {
    headers: { "content-type": "application/json", "x-scalia-csrf": "1", origin: BASE_URL },
    data: { _tag: "Request", id: "1", tag, payload, headers: [] },
  });
  const text = await response.text();
  if (!response.ok()) throw new Error(`${tag}: HTTP ${response.status()} ${text.slice(0, 300)}`);
  const parsed: unknown = JSON.parse(text);
  const messages = (Array.isArray(parsed) ? parsed : [parsed]) as ReadonlyArray<Message>;
  const exit = messages.find((m) => m._tag === "Exit")?.exit;
  if (exit?._tag !== "Success") throw new Error(`${tag} failed: ${text.slice(0, 500)}`);
  return exit.value;
}
