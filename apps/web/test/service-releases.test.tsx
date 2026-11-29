import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ReleasesView } from "@/features/services/releases";

afterEach(cleanup);

const releases = [
  { number: 42, imageDigest: "sha256:9f2c41e8aaaa", status: "live" },
  { number: 41, imageDigest: "sha256:3a7d90c1bbbb", status: "superseded" },
  { number: 39, imageDigest: "sha256:0c44ae9dcccc", status: "failed" },
];

const base = {
  releases,
  canRollback: true,
  rollingBack: undefined,
  refusal: undefined,
  onRollback: () => {},
};

test("the release list shows each retained release and the one serving @002-web @FR-022", () => {
  render(<ReleasesView {...base} />);
  expect(screen.getByText("Release 42")).toBeTruthy();
  expect(screen.getByText("Serving")).toBeTruthy();
  expect(screen.getByText("Failed")).toBeTruthy();
});

test("an empty release list names the next action @002-web @FR-022", () => {
  render(<ReleasesView {...base} releases={[]} />);
  expect(screen.getByText("No release retained")).toBeTruthy();
  expect(screen.getByText(/Publish an image by digest/)).toBeTruthy();
});

test("ReleaseNotRetained shows the cause and the fix the server sent @002-web @FR-022", () => {
  render(
    <ReleasesView
      {...base}
      refusal={{
        tag: "ReleaseNotRetained",
        cause: "Release 12 is older than the last 10 kept.",
        fix: "Roll back to one of the releases listed here.",
      }}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("older than the last 10 kept");
  expect(screen.getByRole("alert").textContent).toContain("Roll back to one of the releases");
});

test("a rollback in progress shows the release it returns to and blocks a second one @002-web @FR-022", () => {
  render(<ReleasesView {...base} rollingBack={{ to: 41 }} />);
  expect(screen.getByText(/Rolling back to release 41/)).toBeTruthy();
  const buttons = screen.queryAllByRole("button", { name: "Roll back" }) as HTMLButtonElement[];
  expect(buttons.every((b) => b.disabled)).toBe(true);
});

test("a viewer sees rollback disabled and the role it needs @002-web @FR-016", () => {
  render(<ReleasesView {...base} canRollback={false} />);
  const button = screen.getByRole("button", { name: "Roll back" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText("Needs deployer")).toBeTruthy();
});

test("rolling back to a retained release calls back with its number @002-web @FR-022", () => {
  const calls: number[] = [];
  render(<ReleasesView {...base} onRollback={(n) => calls.push(n)} />);
  fireEvent.click(screen.getByRole("button", { name: "Roll back" }));
  expect(calls).toEqual([41]);
});
