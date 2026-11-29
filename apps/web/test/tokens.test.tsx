import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { TokensView, type TokensViewProps } from "@/features/settings/tokens-view";
import { renderInRouter } from "./router";

afterEach(cleanup);

const future = "2099-06-30T23:59:59.000Z";
const past = "2020-10-01T00:00:00.000Z";

const token = (id: string, name: string, expiresAt: string) => ({
  id,
  name,
  scopeType: "org" as const,
  scopeId: "org-1",
  role: "deployer" as const,
  expiresAt,
});

const base = (over: Partial<TokensViewProps> = {}): TokensViewProps => ({
  tokens: [token("t1", "ci-deploy", future), token("t2", "migration-2025", past)],
  projects: [],
  onCreate: async () => undefined,
  onRevoke: async () => {},
  ...over,
});

test("a new token is shown once, with the copy warning, and never written to browser storage @002-web @FR-030 @FR-017", async () => {
  const secret = "sct_live_7Fq2Vx9mKp4Rt8Lw3Nz6Hc1Jb5Yd0Ge";
  await renderInRouter(
    <TokensView
      {...base({
        onCreate: async () => ({ id: "t3", token: secret, expiresAt: future }),
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "New token" }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "grafana" } });
  fireEvent.change(screen.getByLabelText("Expires on"), { target: { value: "2099-06-30" } });
  fireEvent.click(screen.getByRole("button", { name: "Create token" }));
  await waitFor(() => expect(screen.getByText(secret)).toBeTruthy());
  expect(screen.getByText("Copy it now. It will not be shown again.")).toBeTruthy();
  expect(JSON.stringify({ ...localStorage })).not.toContain(secret);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain(secret);
});

test("an expired token is listed as inactive, never as active @002-web @FR-030", async () => {
  await renderInRouter(<TokensView {...base()} />);
  expect(screen.getByText("Active · 1")).toBeTruthy();
  expect(screen.getByText("Inactive · 1")).toBeTruthy();
  expect(screen.getByText("Expired")).toBeTruthy();
});

test("a token without an expiry is refused on the expiry field, and nothing is created @002-web @FR-030", async () => {
  let created = false;
  await renderInRouter(
    <TokensView
      {...base({
        onCreate: async () => {
          created = true;
          return undefined;
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "New token" }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "grafana" } });
  fireEvent.click(screen.getByRole("button", { name: "Create token" }));
  expect(screen.getByText("Pick when the token expires.")).toBeTruthy();
  expect(created).toBe(false);
});

test("a token name left empty is refused on its field @002-web @FR-011", async () => {
  await renderInRouter(<TokensView {...base()} />);
  fireEvent.click(screen.getByRole("button", { name: "New token" }));
  fireEvent.click(await screen.findByRole("button", { name: "Create token" }));
  expect(screen.getByText("Name the token so you can tell it apart later.")).toBeTruthy();
});
