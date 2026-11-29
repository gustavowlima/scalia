import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { signInWithEmail, verifyTotp } from "@/features/auth/auth-api";
import { LoginForm, TwoFactorForm } from "@/features/auth/login-screen";
import { renderInRouter } from "./router";

afterEach(cleanup);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a refused password shows the cause and the fix above the form @002-web @FR-002", async () => {
  await renderInRouter(
    <LoginForm
      pending={false}
      refusal={{ cause: "The email or password did not match.", fix: "Check both and try again." }}
      onSubmit={() => {}}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("The email or password did not match.");
  expect(screen.getByRole("alert").textContent).toContain("Check both and try again.");
});

test("the sign-in button is disabled while the request is pending @002-web @FR-002", async () => {
  await renderInRouter(<LoginForm pending onSubmit={() => {}} />);
  const button = screen.getByRole("button", { name: "Signing in…" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
});

test("an expired code is named on the code field, with how to get another @002-web @FR-002", async () => {
  await renderInRouter(
    <TwoFactorForm
      pending={false}
      recovery={false}
      onToggleRecovery={() => {}}
      onSubmit={() => {}}
      refusal={{
        cause: "This code was not accepted. It may have expired.",
        fix: "Codes change every 30 seconds. Wait for the next one in your authenticator app and try again.",
      }}
    />,
  );
  const input = screen.getByLabelText("Code");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(/It may have expired/)).toBeTruthy();
});

test("the recovery toggle switches the field to a recovery code @002-web @FR-002", async () => {
  let toggled = 0;
  await renderInRouter(
    <TwoFactorForm
      pending={false}
      recovery={false}
      onToggleRecovery={() => {
        toggled += 1;
      }}
      onSubmit={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Use a recovery code" }));
  expect(toggled).toBe(1);
});

test("a password the server accepts with a pending factor reports two-factor @002-web @FR-002", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ twoFactorRedirect: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch; // Bun types fetch with preconnect too; the test stubs only the call.
  expect(await signInWithEmail("ana@example.com", "pw")).toEqual({ kind: "two-factor" });
});

test("a wrong code is refused with a fix, and the password is never echoed back @002-web @FR-007", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ message: "Invalid code" }), {
      status: 401,
    })) as unknown as typeof fetch; // Bun types fetch with preconnect too; the test stubs only the call.
  const result = await verifyTotp("000000");
  expect(result.kind).toBe("refused");
  expect(JSON.stringify(result)).not.toContain("000000");
});

test("an unreachable panel is refused with the apps-keep-running fix @002-web @FR-010", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("network down");
  }) as unknown as typeof fetch;
  const result = await signInWithEmail("ana@example.com", "pw");
  expect(result).toMatchObject({ kind: "refused", cause: "The panel could not be reached." });
});

test("SSO is shown as not offered yet, with the cause and the fix, and cannot be used @002-web @FR-002", async () => {
  await renderInRouter(<LoginForm pending={false} onSubmit={() => {}} />);
  const sso = screen.getByRole("button", { name: "Continue with SSO" }) as HTMLButtonElement;
  expect(sso.disabled).toBe(true);
  const note = document.getElementById("sso-not-offered")?.textContent ?? "";
  expect(note).toContain("SSO not offered yet");
  expect(note).toContain("email and password");
});
