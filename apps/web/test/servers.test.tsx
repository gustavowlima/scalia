import { afterEach, expect, test } from "bun:test";
import type { Vm } from "@scalia/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { ServersView } from "@/features/servers/servers-view";
import { vmStatus } from "@/features/servers/vm-status";
import { renderInRouter } from "./router";

afterEach(cleanup);

type VmRow = typeof Vm.Type;

const vm = (id: string, name: string, state: string): VmRow => ({
  id,
  orgId: "org-1",
  name,
  roles: ["worker"],
  state,
});

const noToken = async () => undefined;

test("servers that need attention come first, under their own label @002-web @FR-028", async () => {
  await renderInRouter(
    <ServersView
      vms={[
        vm("a", "vm-app-01", "ready"),
        vm("b", "vm-app-04", "unreachable"),
        vm("c", "vm-app-02", "drift"),
      ]}
      canManage
      onCreateToken={noToken}
    />,
  );
  const names = screen
    .getAllByRole("link")
    .filter((link) => link.getAttribute("href")?.startsWith("/servers/"))
    .map((link) => link.textContent ?? "");
  expect(names[0]).toContain("vm-app-04");
  expect(names[1]).toContain("vm-app-02");
  expect(names[2]).toContain("vm-app-01");
  expect(screen.getByText("Needs attention · 2")).toBeTruthy();
  expect(screen.getByText("Other servers · 1")).toBeTruthy();
});

test("a server that stopped answering shows Not answering, as the panel reports it @002-web @FR-028", async () => {
  await renderInRouter(
    <ServersView vms={[vm("b", "vm-app-04", "unreachable")]} canManage onCreateToken={noToken} />,
  );
  expect(screen.getByText("Not answering")).toBeTruthy();
  expect(vmStatus("unreachable").tone).toBe("danger");
});

test("the summary counts online, moving services off and not answering servers @002-web @FR-028", async () => {
  await renderInRouter(
    <ServersView
      vms={[
        vm("a", "vm-app-01", "ready"),
        vm("b", "vm-app-02", "ready"),
        vm("c", "vm-app-03", "draining"),
        vm("d", "vm-app-04", "unreachable"),
      ]}
      canManage
      onCreateToken={noToken}
    />,
  );
  const summary = screen.getByLabelText("Server summary").textContent ?? "";
  expect(summary).toContain("4 servers");
  expect(summary).toContain("2 online");
  expect(summary).toContain("1 moving services off");
  expect(summary).toContain("1 not answering");
});

test("with no servers the empty state names Add server as the next action @002-web @FR-015", async () => {
  await renderInRouter(<ServersView vms={[]} canManage onCreateToken={noToken} />);
  expect(screen.getByText("No servers yet")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Add server" }).length).toBeGreaterThan(0);
});

test("a deployer sees Add server disabled, with the role it needs @002-web @FR-016", async () => {
  await renderInRouter(
    <ServersView vms={[vm("a", "vm-app-01", "ready")]} canManage={false} onCreateToken={noToken} />,
  );
  const button = screen.getByRole("button", { name: "Add server" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText("Needs owner or admin")).toBeTruthy();
});

test("the registration token is shown once in the dialog and never written to browser storage @002-web @FR-017", async () => {
  const token = "reg_7f3c9a1e5b0d4c2a8e6f1b9d3a5c7e9f";
  await renderInRouter(
    <ServersView
      vms={[]}
      canManage
      onCreateToken={async () => ({ token, expiresAt: "2026-11-28T12:00:00.000Z" })}
    />,
  );
  fireEvent.click(screen.getAllByRole("button", { name: "Add server" })[0] as HTMLElement);
  fireEvent.click(await screen.findByRole("checkbox", { name: "worker" }));
  fireEvent.click(screen.getByRole("button", { name: "Create token" }));
  await waitFor(() => expect(screen.getByText(token)).toBeTruthy());
  expect(screen.getByText("Copy it now. It will not be shown again.")).toBeTruthy();
  expect(JSON.stringify({ ...localStorage })).not.toContain(token);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain(token);
});

test("a registration with no role picked is refused on the roles field @002-web @FR-011", async () => {
  let called = false;
  await renderInRouter(
    <ServersView
      vms={[]}
      canManage
      onCreateToken={async () => {
        called = true;
        return undefined;
      }}
    />,
  );
  fireEvent.click(screen.getAllByRole("button", { name: "Add server" })[0] as HTMLElement);
  fireEvent.click(await screen.findByRole("button", { name: "Create token" }));
  expect(screen.getByText("Pick at least one role.")).toBeTruthy();
  expect(called).toBe(false);
});

test("a refused token request shows the cause and the fix, not a stack trace @002-web @FR-010", async () => {
  await renderInRouter(
    <ServersView
      vms={[]}
      canManage
      onCreateToken={async () => {
        throw Object.assign(new Error("boom"), {
          _tag: "ValidationError",
          cause: "The expiry is in the past.",
          fix: "Pick a later expiry.",
        });
      }}
    />,
  );
  fireEvent.click(screen.getAllByRole("button", { name: "Add server" })[0] as HTMLElement);
  fireEvent.click(await screen.findByRole("checkbox", { name: "edge" }));
  fireEvent.click(screen.getByRole("button", { name: "Create token" }));
  await waitFor(() => expect(screen.getByText(/The expiry is in the past/)).toBeTruthy());
  expect(screen.getByText(/Pick a later expiry/)).toBeTruthy();
  expect(document.body.textContent).not.toContain("boom");
});
