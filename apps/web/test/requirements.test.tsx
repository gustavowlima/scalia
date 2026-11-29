import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Button } from "@/components";
import { RoleAction } from "@/components/states";
import { rollup, stateOf } from "@/features/projects/project-summary";
import { DeployProgress } from "@/features/services/deploy-view";
import { GeneralScreen } from "@/features/settings/general-screen";
import { renderInRouter } from "./router";

// Requirement checks that have no other home: FR-041 (deployer or above), FR-057 (project state in words), FR-058
// (deploy in progress), FR-061 (Settings General), SC-007 (screens use only the design system's components and tokens).

afterEach(cleanup);

test("deploy, rollback and edit need deployer or above: the viewer sees the action disabled, with the role named @002-web @FR-041", () => {
  render(
    <RoleAction allowed={false} need="deployer">
      <Button tone="primary">Deploy image</Button>
    </RoleAction>,
  );
  const button = screen.getByRole("button", { name: "Deploy image" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText("Needs deployer")).toBeTruthy();
});

test("a project reads as failing, deploying, healthy or idle, from its services' releases @002-web @FR-057", () => {
  const service = (id: string) => ({ id }) as never;
  const release = (serviceId: string, status: string) =>
    ({ serviceId, status, number: 1 }) as never;
  const services = [service("a"), service("b")];
  expect(stateOf(rollup(services, [release("a", "live"), release("b", "failed")]))).toBe(
    "degraded",
  );
  expect(stateOf(rollup(services, [release("a", "live"), release("b", "pending")]))).toBe(
    "deploying",
  );
  expect(stateOf(rollup(services, [release("a", "live"), release("b", "live")]))).toBe("healthy");
  expect(stateOf(rollup(services, []))).toBe("idle");
});

test("a deploy in progress names its phase and says the current release keeps serving @002-web @FR-058", () => {
  render(<DeployProgress phase="health_wait" keeping={41} />);
  expect(screen.getByText("Waiting for health checks")).toBeTruthy();
  expect(
    screen.getByText(
      /The current release keeps serving traffic until the new replicas pass their health checks/,
    ),
  ).toBeTruthy();
});

test("Settings General lists the fields the panel has no setting for, and checks the panel on request @002-web @FR-061", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new TypeError("network down");
  }) as unknown as typeof fetch;
  try {
    await renderInRouter(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <GeneralScreen />
      </QueryClientProvider>,
      "/settings",
    );
    expect(screen.getAllByText("Not set").length).toBe(3);
    expect(screen.getByText("Base domain")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(screen.getByText(/The panel did not answer/)).toBeTruthy());
  } finally {
    globalThis.fetch = realFetch;
  }
});

// SC-007: the screens import only the product components (`@/components`) and the design tokens; no colour literal,
// no direct import of the shadcn primitives (`@/components/ui`) or of radix-ui.
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".tsx") ? [full] : [];
  });

test("screens use only the design system: no colour literal, no direct primitive import @002-web @SC-007", () => {
  const root = path.resolve(import.meta.dir, "../src");
  const files = [...walk(path.join(root, "features")), ...walk(path.join(root, "routes"))];
  const offenders: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const hex = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/.test(text);
    const primitive = /from\s+["'](@\/components\/ui|radix-ui)/.test(text);
    if (hex || primitive) offenders.push(path.relative(root, file));
  }
  expect(offenders).toEqual([]);
});
