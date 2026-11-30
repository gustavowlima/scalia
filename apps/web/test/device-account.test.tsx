import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { secretOf } from "@/features/account/account-api";
import { SessionList } from "@/features/account/security-screen";
import { PasswordStep, TotpVerifyStep } from "@/features/account/two-factor-dialog";
import { sessionName } from "@/features/account/user-agent";
import { DeviceApproval, DeviceScreen } from "@/features/device/device-screen";
import { deviceRefusal } from "@/lib/auth-http";

afterEach(cleanup);

test("an expired sign-in code says so and how to get another @002-web @FR-020", () => {
  const refusal = deviceRefusal("EXPIRED_USER_CODE");
  expect(refusal.cause).toBe("This sign-in code has expired.");
  expect(refusal.fix).toContain("scalia login");
});

test("a link without a code says the code is missing, with the way to get one @002-web @FR-020", () => {
  // The session is seeded: without it the screen asks the real network, and the request outlives this file.
  const client = new QueryClient();
  client.setQueryData(["session"], {
    user: { id: "u1", twoFactorEnabled: true },
    session: { id: "s1" },
  });
  render(
    <QueryClientProvider client={client}>
      <DeviceScreen />
    </QueryClientProvider>,
  );
  expect(screen.getByText(/No sign-in code came with this link/)).toBeTruthy();
  expect(screen.getByText(/scalia login/)).toBeTruthy();
});

test("the approval shows the code as the CLI printed it and sends the choice @002-web @FR-020", () => {
  const calls: string[] = [];
  render(
    <DeviceApproval
      code="WDJB-MJHT"
      busy={false}
      onApprove={() => calls.push("approve")}
      onDeny={() => calls.push("deny")}
    />,
  );
  expect(screen.getByText("WDJB-MJHT")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect(calls).toEqual(["approve", "deny"]);
});

test("the set-up shows the key and the backup codes, and Turn on waits for a code @002-web @FR-020", () => {
  const verified: string[] = [];
  render(
    <TotpVerifyStep
      totpURI="otpauth://totp/Scalia:gustavo?secret=JBSWY3DPEHPK3PXP&issuer=Scalia"
      backupCodes={["a1b2-c3d4", "e5f6-g7h8"]}
      pending={false}
      onVerify={(code) => verified.push(code)}
    />,
  );
  expect(screen.getByText("JBSWY3DPEHPK3PXP")).toBeTruthy();
  expect(screen.getByText("a1b2-c3d4")).toBeTruthy();
  const turnOn = screen.getByRole("button", { name: "Turn on" }) as HTMLButtonElement;
  expect(turnOn.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Code from your app"), { target: { value: "123456" } });
  fireEvent.click(turnOn);
  expect(verified).toEqual(["123456"]);
});

test("the secret is read from the set-up URI, and a broken URI gives none @002-web @FR-020", () => {
  expect(secretOf("otpauth://totp/Scalia:x?secret=JBSWY3DPEHPK3PXP")).toBe("JBSWY3DPEHPK3PXP");
  expect(secretOf("not a uri")).toBeUndefined();
});

test("the password step does not send an empty password @002-web @FR-020", () => {
  const sent: string[] = [];
  render(<PasswordStep label="Continue" pending={false} onSubmit={(p) => sent.push(p)} />);
  const button = screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Your password"), { target: { value: "correct horse" } });
  fireEvent.click(button);
  expect(sent).toEqual(["correct horse"]);
});

test("the session the browser is using is marked Current and has no Sign out @002-web @FR-020", () => {
  const rows = [
    {
      id: "sess-now",
      token: "t1",
      userAgent: "Chrome on macOS",
      createdAt: "2026-11-27T10:00:00.000Z",
    },
    {
      id: "sess-old",
      token: "t2",
      userAgent: "Firefox on Linux",
      createdAt: "2026-11-20T10:00:00.000Z",
    },
  ];
  render(<SessionList rows={rows} currentId="sess-now" pending={false} onRevoke={() => {}} />);
  expect(screen.getByText("Current")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Sign out" }).length).toBe(1);
});

test("S03 each session is named by its browser and system, read from the user agent @002-web @FR-020", () => {
  const chromeWin =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const safariMac =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
  const edge = `${chromeWin} Edg/131.0.0.0`;
  const firefoxLinux = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1";
  expect(sessionName(chromeWin)).toBe("Chrome on Windows");
  expect(sessionName(safariMac)).toBe("Safari on macOS");
  expect(sessionName(edge)).toBe("Edge on Windows");
  expect(sessionName(firefoxLinux)).toBe("Firefox on Linux");
  expect(sessionName(iphone)).toBe("Chrome on iOS");
  expect(sessionName("scalia-cli/0.4.1")).toBe("scalia-cli/0.4.1");
  expect(sessionName(undefined)).toBe("Unknown browser or app");

  render(
    <SessionList
      rows={[{ id: "now", userAgent: chromeWin, createdAt: "2026-11-27T10:00:00.000Z" }]}
      currentId="now"
      pending={false}
      onRevoke={() => {}}
    />,
  );
  expect(screen.getByText("Chrome on Windows")).toBeTruthy();
  expect(screen.getByText("Current")).toBeTruthy();
});
