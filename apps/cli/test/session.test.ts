import { afterAll, expect, test } from "bun:test";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { CLI_CLIENT_ID, deviceLogin } from "@/session";

// T047, T052, T035: scalia login runs the panel's device flow and keeps the session token and the organization.
type Mode = { tokenAnswers: Array<Record<string, string>>; activeOrganizationId: string | null };
let mode: Mode = { tokenAnswers: [], activeOrganizationId: "org-1" };
const requests: Array<{
  path: string;
  body: Record<string, string> | null;
  authorization: string | null;
}> = [];

const panel = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const path = new URL(request.url).pathname;
    const body =
      request.method === "POST" ? ((await request.json()) as Record<string, string>) : null;
    requests.push({ path, body, authorization: request.headers.get("authorization") });
    if (path === "/api/auth/device/code")
      return Response.json({
        device_code: "dc-1",
        user_code: "ABCD-EFGH",
        verification_uri: "/device",
        verification_uri_complete: "/device?user_code=ABCD-EFGH",
        interval: 0,
        expires_in: 60,
      });
    if (path === "/api/auth/device/token") {
      const answer = mode.tokenAnswers.shift() ?? { error: "expired_token" };
      return Response.json(answer, { status: "access_token" in answer ? 200 : 400 });
    }
    if (path === "/api/auth/get-session")
      return Response.json({
        user: { email: "ana@example.com", name: "Ana" },
        session: { activeOrganizationId: mode.activeOrganizationId },
      });
    return new Response("not found", { status: 404 });
  },
});
afterAll(() => panel.stop(true));
const panelUrl = `http://127.0.0.1:${panel.port}`;

const login = (org?: string) => {
  const shown: Array<{ url: string; userCode: string }> = [];
  return Effect.runPromise(
    deviceLogin({
      panelUrl,
      deviceName: "laptop",
      org,
      show: (v) => Effect.sync(() => void shown.push(v)),
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.result),
  ).then((result) => ({ result, shown }));
};

test("login shows the approval URL, polls until approved, and returns the token and the active organization", async () => {
  requests.length = 0;
  mode = {
    tokenAnswers: [{ error: "authorization_pending" }, { access_token: "sess-1" }],
    activeOrganizationId: "org-1",
  };
  const { result, shown } = await login();
  expect(shown).toEqual([{ url: `${panelUrl}/device?user_code=ABCD-EFGH`, userCode: "ABCD-EFGH" }]);
  expect(result._tag).toBe("Success");
  if (result._tag === "Success")
    expect(result.success).toEqual({ token: "sess-1", orgId: "org-1", email: "ana@example.com" });
  expect(requests.filter((r) => r.path === "/api/auth/device/token").length).toBe(2);
  expect(requests[0]?.body).toEqual({ client_id: CLI_CLIENT_ID, device_name: "laptop" });
  expect(requests.at(-1)?.authorization).toBe("Bearer sess-1");
});

test("a denied code stops the login with a cause and a fix", async () => {
  mode = {
    tokenAnswers: [{ error: "access_denied", error_description: "The user denied the request" }],
    activeOrganizationId: "org-1",
  };
  const { result } = await login();
  expect(result._tag).toBe("Failure");
  if (result._tag === "Failure") expect(result.failure.message).toBe("the sign-in was denied");
});

test("an account with no single organization needs --org, and --org is used when given", async () => {
  mode = { tokenAnswers: [{ access_token: "sess-2" }], activeOrganizationId: null };
  const refused = await login();
  expect(refused.result._tag).toBe("Failure");
  if (refused.result._tag === "Failure") expect(refused.result.failure.fix).toContain("--org");
  mode = { tokenAnswers: [{ access_token: "sess-3" }], activeOrganizationId: null };
  const chosen = await login("org-9");
  expect(chosen.result._tag === "Success" ? chosen.result.success.orgId : "").toBe("org-9");
});
