import { afterEach, expect, test } from "bun:test";
import { DuplicateRequest, Forbidden, NotFound, ValidationError } from "@scalia/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { HttpClientError } from "effect/http";
import { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";
import {
  Button,
  Converging,
  EmptyState,
  ErrorNotice,
  OneTimeSecret,
  OperationPhases,
  RoleAction,
} from "@/components";
import { redact } from "@/lib/log";
import { safeNext, sessionRedirect } from "@/lib/session";
import { isDuplicate, toUiError } from "@/rpc/errors";

afterEach(cleanup);

test("a screen without a session goes to /login and comes back to the asked route @002-web @FR-001", () => {
  expect(sessionRedirect(null, "/servers?tab=pools")).toEqual({
    to: "/login",
    search: { next: "/servers?tab=pools" },
  });
  expect(safeNext("/servers")).toBe("/servers");
  expect(safeNext("//evil.example")).toBe("/");
  expect(safeNext("https://evil.example")).toBe("/");
});

test("without 2FA the person is sent to security setup before any other screen @002-web @FR-002", () => {
  const no2fa = { user: { id: "u1", twoFactorEnabled: false } };
  expect(sessionRedirect(no2fa, "/projects")).toEqual({ to: "/account/security" });
  expect(sessionRedirect(no2fa, "/account/security")).toBeUndefined();
  expect(
    sessionRedirect({ user: { id: "u1", twoFactorEnabled: true } }, "/projects"),
  ).toBeUndefined();
});

test("screen event logs drop secret values, tokens and credentials @002-web @FR-007", () => {
  expect(
    redact({ name: "DATABASE_URL", value: "postgres://x", nested: [{ token: "t", ok: 1 }] }),
  ).toEqual({
    name: "DATABASE_URL",
    value: "[redacted]",
    nested: [{ token: "[redacted]", ok: 1 }],
  });
});

test("a typed error shows the cause and the fix from the panel, no stack @002-web @FR-010", () => {
  const ui = toUiError(new NotFound({ cause: "no project p1", fix: "Check the project id" }));
  expect(ui).toEqual({ tag: "NotFound", cause: "no project p1", fix: "Check the project id" });
  render(<ErrorNotice error={ui} />);
  expect(screen.getByRole("alert").textContent).toBe("no project p1. Check the project id.");
  expect(toUiError(new Error("boom at x.ts:12")).cause).not.toContain("x.ts");
});

test("a ValidationError points at its field @002-web @FR-011", () => {
  const ui = toUiError(
    new ValidationError({ cause: "port 0", fix: "Use 1 to 65535", field: "port" }),
  );
  expect(ui.field).toBe("port");
});

test("a panel that cannot be reached is offline, with the network fix @002-web @FR-010", () => {
  const ui = toUiError(
    new RpcClientError.RpcClientError({
      reason: new HttpClientError.HttpClientErrorSchema({
        _tag: "HttpError",
        kind: "TransportError",
        cause: new TypeError("fetch failed"),
      }),
    }),
  );
  expect(ui).toEqual({
    tag: "Offline",
    cause: "The panel could not be reached.",
    fix: "Check your connection; your apps keep running. Try again in a moment.",
  });
});

test("a failed socket upgrade is offline, like any other socket failure @002-web @FR-010", () => {
  const ui = toUiError(
    new RpcClientError.RpcClientError({
      reason: new Socket.SocketUpgradeError({ cause: new Error("tls handshake") }),
    }),
  );
  expect(ui).toEqual({
    tag: "Offline",
    cause: "The panel could not be reached.",
    fix: "Check your connection; your apps keep running. Try again in a moment.",
  });
});

test("an answer the app cannot read is a protocol failure, and the fix is the version check @002-web @FR-010", () => {
  const decode = toUiError(
    new RpcClientError.RpcClientError({
      reason: new HttpClientError.HttpClientErrorSchema({
        _tag: "HttpError",
        kind: "DecodeError",
        cause: new SyntaxError("Unexpected token"),
      }),
    }),
  );
  const defect = toUiError(
    new RpcClientError.RpcClientError({
      reason: new RpcClientError.RpcClientDefect({
        message: "unknown message tag",
        cause: new Error("bad frame"),
      }),
    }),
  );
  for (const ui of [decode, defect]) {
    expect(ui).toEqual({
      tag: "ProtocolError",
      cause: "The panel answered with something the app could not read.",
      fix: "Check that the app and the panel run the same version, then reload the page.",
    });
  }
});

// The panel's answer with this status and body, through the real call(): the status error, its body and the
// screen's classification of it. The fetch is restored after each answer.
const panelAnswers = async (status: number, body: string) => {
  const { call } = await import("@/rpc/client");
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(body, { status })) as unknown as typeof fetch;
  try {
    const failure = await call((panel) => panel["project.list"]({ orgId: "o1" })).then(
      () => {
        throw new Error(`the call with status ${status} succeeded`);
      },
      (error: unknown) => error,
    );
    return toUiError(failure);
  } finally {
    globalThis.fetch = original;
  }
};

test("a 401 with no body says the session ended, and the fix is to sign in again @002-web @FR-010", async () => {
  expect(await panelAnswers(401, "")).toEqual({
    tag: "Unauthenticated",
    cause: "Your session has ended.",
    fix: "Sign in again.",
  });
});

test("a 401 whose body names the refusal shows the panel's cause and fix @002-web @FR-010", async () => {
  const body = JSON.stringify({
    _tag: "Unauthenticated",
    cause: "API token was revoked",
    fix: "Send 'Authorization: Bearer <token>' with a token issued by the panel.",
  });
  expect(await panelAnswers(401, body)).toEqual({
    tag: "Unauthenticated",
    cause: "API token was revoked",
    fix: "Send 'Authorization: Bearer <token>' with a token issued by the panel.",
  });
});

// The browser guard answers 403 on the HTTP edge. Its body echoes the request's Origin, so the screen shows the fixed
// guard text instead of that body.
test("a 403 from the browser guard is a refused request, not a role denial, and its body is not shown @002-web @FR-004", async () => {
  const body = JSON.stringify({
    _tag: "Forbidden",
    cause:
      'requests from origin "https://evil.example" are not accepted; only the panel\'s own origin is',
    fix: "Open the panel from its own address; other sites cannot call the panel API",
  });
  expect(await panelAnswers(403, body)).toEqual({
    tag: "BrowserGuard",
    cause: "The request was refused by the browser guard.",
    fix: "Reload the page; if this keeps happening, sign in again.",
  });
});

// A role denial is a typed Forbidden in the panel's answer, not an HTTP 403: it keeps its tag and the panel's text, so
// the servers screen shows its "Ask one of them for access" callout.
test("a role denial is the Forbidden the panel sends, with the panel's cause and fix @002-web @FR-016", () => {
  expect(
    toUiError(
      new Forbidden({
        cause: "Only owners and admins can see servers.",
        fix: "Ask an owner for access.",
      }),
    ),
  ).toEqual({
    tag: "Forbidden",
    cause: "Only owners and admins can see servers.",
    fix: "Ask an owner for access.",
  });
});

// Any other status is the generic HTTP error. The panel's body is not shown.
test("a 500 from the panel is the generic HTTP error with its status, and its body is not shown @002-web @FR-010", async () => {
  expect(await panelAnswers(500, "Error: connect ECONNREFUSED at db.ts:4")).toEqual({
    tag: "HttpError",
    cause: "The panel answered HTTP 500.",
    fix: "Try again in a moment. Your apps keep running.",
  });
});

test("a repeated request is not an error @002-web @FR-010", () => {
  expect(isDuplicate(new DuplicateRequest({ cause: "same key", fix: "none" }))).toBe(true);
  expect(isDuplicate(new NotFound({ cause: "x", fix: "y" }))).toBe(false);
});

test("a written change shows converging, never done @002-web @FR-012", () => {
  render(<Converging />);
  expect(screen.getByText("Converging")).toBeDefined();
  expect(screen.queryByText(/done/i)).toBeNull();
});

test("a long operation shows its phases with the current one @002-web @FR-013", () => {
  render(
    <OperationPhases
      phases={[
        { name: "pending", label: "Queued" },
        { name: "scaling_new", label: "Starting new replicas" },
        { name: "done", label: "Live" },
      ]}
      current="scaling_new"
    />,
  );
  const items = screen.getAllByRole("listitem");
  expect(items.map((li) => li.getAttribute("data-state"))).toEqual(["done", "active", "pending"]);
  expect(items[1]?.getAttribute("aria-current")).toBe("step");
});

test("an empty list names the next action the person may take @002-web @FR-015", () => {
  render(
    <EmptyState
      icon={null}
      title="No services yet"
      hint="Services you create here will show up in this list."
      action={
        <RoleAction allowed need="deployer">
          <Button>New service</Button>
        </RoleAction>
      }
    />,
  );
  expect(screen.getByRole("button", { name: "New service" }).hasAttribute("disabled")).toBe(false);
});

test("an action the role cannot take is disabled and names the role it needs @002-web @FR-016", () => {
  render(
    <RoleAction allowed={false} need="admin">
      <Button>Create project</Button>
    </RoleAction>,
  );
  expect(screen.getByRole("button", { name: "Create project" }).hasAttribute("disabled")).toBe(
    true,
  );
  expect(screen.getByText("Needs admin")).toBeDefined();
});

test("a new token is shown once and gone after the screen closes @002-web @FR-017", () => {
  const { unmount } = render(<OneTimeSecret value="sk_live_123" />);
  expect(screen.getByText("sk_live_123")).toBeDefined();
  expect(screen.getByText(/will not be shown again/)).toBeDefined();
  unmount();
  expect(document.body.textContent).not.toContain("sk_live_123");
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("sk_live_123");
});

test("every RPC call sends the anti-CSRF header with the same-origin cookie @002-web @FR-004", async () => {
  const { call } = await import("@/rpc/client");
  const seen: Request[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Request(input, init));
    return new Response("[]", { status: 403 });
  }) as typeof fetch;
  try {
    await call((panel) => panel["project.list"]({ orgId: "o1" })).catch(() => undefined);
  } finally {
    globalThis.fetch = original;
  }
  expect(seen[0]?.headers.get("x-scalia-csrf")).toBe("1");
  expect(new URL(seen[0]?.url ?? "").pathname).toMatch(/^\/rpc\/?$/);
  expect(seen[0]?.credentials).toBe("same-origin");
});
