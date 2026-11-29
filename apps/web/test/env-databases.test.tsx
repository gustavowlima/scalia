import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { DatabasesList } from "@/features/databases/env-databases";
import { routes } from "@/lib/routes";
import { renderInRouter } from "./router";

afterEach(cleanup);

const linkOf = (databaseId: string) =>
  routes.database({ project: "checkout", env: "production", databaseId });

test("the environment lists its databases, each a link to its page, with its status @002-web @FR-027", async () => {
  await renderInRouter(
    <DatabasesList
      databases={[
        { id: "db-1", name: "orders", version: "18", sizeClass: "small", status: "ready" },
        { id: "db-2", version: "18", sizeClass: "nano", status: "failed" },
      ]}
      linkOf={linkOf}
      onNew={() => {}}
    />,
  );
  expect(screen.getByText("Databases · 2")).toBeTruthy();
  const link = screen.getByText("orders").closest("a");
  expect(link?.getAttribute("href")).toBe("/p/checkout/e/production/databases/db-1");
  expect(screen.getByText("failed")).toBeTruthy();
});

test("an environment with no database says so, and New database starts the creation @002-web @FR-027", async () => {
  let opened = 0;
  await renderInRouter(
    <DatabasesList
      databases={[]}
      linkOf={linkOf}
      onNew={() => {
        opened += 1;
      }}
    />,
  );
  expect(screen.getByText("No databases yet")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New database" }));
  expect(opened).toBe(1);
});
