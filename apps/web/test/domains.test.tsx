import { afterEach, expect, test } from "bun:test";
import type { Domain } from "@scalia/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renewalAlert } from "@/features/domains/domain-status";
import { AddDomainForm, DomainList, DomainVerifyCard } from "@/features/domains/domains-section";

afterEach(cleanup);

const custom = (status: string, host = "pay.checkout.com.br"): typeof Domain.Type => ({
  id: "dom_1",
  serviceId: "svc_1",
  host,
  kind: "custom",
  status,
  expectedTxt: `_scalia-verify.${host} TXT scalia-site-verification=k3P9vQ2mX7tR`,
});

const auto: typeof Domain.Type = {
  id: "dom_0",
  serviceId: "svc_1",
  host: "checkout-api.btb.dev",
  kind: "auto",
  status: "active",
  expectedTxt: "",
};

test("a new custom domain shows the TXT record to create and the verify action @002-web @FR-024", () => {
  render(
    <DomainVerifyCard
      domain={custom("pending_verification")}
      canWrite
      pending={false}
      onVerify={() => {}}
    />,
  );
  expect(
    screen.getByText(
      /_scalia-verify\.pay\.checkout\.com\.br TXT scalia-site-verification=k3P9vQ2mX7tR/,
    ),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Verify again" })).toBeTruthy();
});

test("a verification that fails names the cause and the fix, from the panel @002-web @FR-024", () => {
  render(
    <DomainVerifyCard
      domain={custom("pending_verification")}
      canWrite
      pending={false}
      error={{
        tag: "NotVerified",
        cause: "no TXT record at _scalia-verify.pay.checkout.com.br carries the verification value",
        fix: "Add the TXT record and verify again",
      }}
      onVerify={() => {}}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("no TXT record at _scalia-verify");
  expect(screen.getByRole("alert").textContent).toContain("Add the TXT record and verify again");
});

test("a viewer sees the verify control disabled with the role it needs @002-web @FR-024 @FR-046", () => {
  render(
    <DomainVerifyCard
      domain={custom("pending_verification")}
      canWrite={false}
      pending={false}
      onVerify={() => {}}
    />,
  );
  const button = screen.getByRole("button", { name: "Verify again" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText("Needs admin")).toBeTruthy();
});

test("the automatic subdomain is always on and has no remove control @002-web @FR-024", () => {
  render(<DomainList domains={[auto]} canWrite onRemove={() => {}} />);
  expect(screen.getByText("Automatic subdomain · always on")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
});

test("a custom domain shows its state in words, and remove needs admin @002-web @FR-024 @FR-046", () => {
  render(<DomainList domains={[custom("renewal_failed")]} canWrite={false} onRemove={() => {}} />);
  expect(screen.getByText("Renewal failed")).toBeTruthy();
  const remove = screen.getByRole("button", { name: "Remove" }) as HTMLButtonElement;
  expect(remove.disabled).toBe(true);
});

test("a host already used elsewhere is named on the host field @002-web @FR-024", () => {
  render(
    <AddDomainForm
      pending={false}
      error={{
        tag: "HostTaken",
        cause: "pay.checkout.com.br belongs to another service.",
        fix: "Use another host, or remove it from the other service first.",
      }}
      onSubmit={() => {}}
    />,
  );
  const input = screen.getByLabelText("Domain") as HTMLInputElement;
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(/belongs to another service/)).toBeTruthy();
});

test("submitting the add form sends the typed host @002-web @FR-024", () => {
  const sent: string[] = [];
  render(<AddDomainForm pending={false} onSubmit={(host) => sent.push(host)} />);
  fireEvent.change(screen.getByLabelText("Domain"), { target: { value: "pay.checkout.com.br" } });
  fireEvent.click(screen.getByRole("button", { name: "Add domain" }));
  expect(sent).toEqual(["pay.checkout.com.br"]);
});

test("a failed renewal within 21 days of expiry raises the alert with the fix @002-web @FR-024", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  const inTenDays = new Date(now.getTime() + 10 * 86_400_000).toISOString();
  expect(
    renewalAlert(
      { host: "pay.checkout.com.br", status: "renewal_failed", certExpiresAt: inTenDays },
      now,
    ),
  ).toContain("expires in 10 days and renewal failed");
});

test("no alert when the renewal has not failed or the expiry is more than 21 days away @002-web @FR-024", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  const inTenDays = new Date(now.getTime() + 10 * 86_400_000).toISOString();
  const inForty = new Date(now.getTime() + 40 * 86_400_000).toISOString();
  expect(
    renewalAlert({ host: "a.dev", status: "active", certExpiresAt: inTenDays }, now),
  ).toBeUndefined();
  expect(
    renewalAlert({ host: "a.dev", status: "renewal_failed", certExpiresAt: inForty }, now),
  ).toBeUndefined();
});

test("S10 the automatic subdomain is the first row, before the custom domains @002-web @FR-024", () => {
  render(<DomainList domains={[custom("active"), auto]} exposed canWrite onRemove={() => {}} />);
  const text = document.body.textContent ?? "";
  expect(text.indexOf(auto.host)).toBeLessThan(text.indexOf("Custom domain"));
  expect(screen.queryByText("Not assigned yet")).toBeNull();
});

test("S10 before its first deploy, a public service still lists its automatic subdomain row @002-web @FR-024", () => {
  render(<DomainList domains={[]} exposed canWrite onRemove={() => {}} />);
  expect(screen.getByText("Automatic subdomain")).toBeTruthy();
  expect(screen.getByText("Not assigned yet")).toBeTruthy();
});

test("S10 a private service says it has no automatic subdomain @002-web @FR-024", () => {
  render(<DomainList domains={[]} exposed={false} canWrite onRemove={() => {}} />);
  expect(screen.getByText("Private")).toBeTruthy();
});
