import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { VariablesView } from "@/features/services/drawer/variables";

afterEach(cleanup);

const secrets = [
  { name: "DATABASE_URL", version: 3 },
  { name: "SENTRY_DSN", version: 1 },
];

test("a secret shows a lock and its name, never its value @002-web @FR-025", () => {
  render(<VariablesView secrets={secrets} shared={[]} />);
  expect(screen.getAllByTitle("secret").length).toBe(2);
  expect(screen.getByText("DATABASE_URL")).toBeTruthy();
  expect(screen.getAllByText("••••••••").length).toBe(2);
});

test("the shared variables sit in a group that opens on demand @002-web @FR-025", () => {
  render(<VariablesView secrets={secrets} shared={["APP_URL", "TZ", "STRIPE_KEY"]} />);
  expect(screen.getByText("Shared with every service · 3")).toBeTruthy();
  expect(screen.queryByText("APP_URL")).toBeNull();
  fireEvent.click(screen.getByText("Shared with every service · 3"));
  expect(screen.getByText("APP_URL")).toBeTruthy();
});

test("an empty service with nothing shared names the next action @002-web @FR-025", () => {
  render(<VariablesView secrets={[]} shared={[]} onAdd={() => {}} />);
  expect(screen.getByText("No variables yet")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add variable" })).toBeTruthy();
});

test("a linked database URL shows a link icon and the database it comes from, never a value @002-web @FR-025", () => {
  render(
    <VariablesView
      secrets={[]}
      shared={[]}
      linked={[{ name: "DATABASE_URL", from: "orders-db" }]}
    />,
  );
  expect(screen.getAllByTitle("linked").length).toBe(1);
  expect(screen.getByText("from orders-db")).toBeTruthy();
  expect(screen.queryByText("postgres://")).toBeNull();
});

// FR-025: the service's own secrets can be added and deleted from the tab; shared ones are read-only here.
test("own secrets have a delete action, shared ones do not, and the add button is shown @002-web @FR-025", () => {
  const deleted: string[] = [];
  let added = 0;
  render(
    <VariablesView
      secrets={[{ name: "API_KEY" }]}
      shared={["SHARED_TOKEN"]}
      onAdd={() => {
        added += 1;
      }}
      onDelete={(name) => deleted.push(name)}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete API_KEY" }));
  expect(deleted).toEqual(["API_KEY"]);
  expect(screen.queryByRole("button", { name: "Delete SHARED_TOKEN" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add variable" }));
  expect(added).toBe(1);
});
