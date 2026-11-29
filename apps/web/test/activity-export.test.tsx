import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ExportTrail } from "@/features/activity/export-trail";

const withClient = (ui: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {ui}
  </QueryClientProvider>
);

// FR-060: the Activity export runs audit.export with the filters the screen can send, shows "Exporting" while it runs,
// and says how many events are ready. A refused export shows its cause and fix.

afterEach(cleanup);

const withBlobUrl = () => {
  const original = URL.createObjectURL;
  URL.createObjectURL = () => "blob:scalia-export";
  return () => {
    URL.createObjectURL = original;
  };
};

test("export shows Exporting while it runs, then the count of events ready to download @002-web @FR-060", async () => {
  const restore = withBlobUrl();
  try {
    let finish: (events: ReadonlyArray<unknown>) => void = () => {};
    const run = () =>
      new Promise<ReadonlyArray<unknown>>((resolve) => {
        finish = resolve;
      });
    render(<ExportTrail run={run} filters={{}} />);
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.getByRole("status").textContent).toContain("Exporting");
    finish([{ id: "1" }, { id: "2" }, { id: "3" }]);
    await waitFor(() => expect(screen.getByRole("link").textContent).toContain("Ready: 3 events"));
  } finally {
    restore();
  }
});

test("export sends the action and period filters the screen has @002-web @FR-060", async () => {
  const restore = withBlobUrl();
  try {
    const seen: Array<unknown> = [];
    const run = async (filters: unknown) => {
      seen.push(filters);
      return [];
    };
    render(
      <ExportTrail
        run={run}
        filters={{ action: "deploy.start", from: "2026-11-21T00:00:00.000Z" }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(seen.length).toBe(1));
    expect(seen[0]).toEqual({ action: "deploy.start", from: "2026-11-21T00:00:00.000Z" });
  } finally {
    restore();
  }
});

test("a refused export shows its cause and fix, not a stack trace @002-web @FR-060", async () => {
  const run = async () => {
    throw {
      _tag: "Forbidden",
      cause: "Only admins can export the audit trail.",
      fix: "Ask an admin to export it.",
    };
  };
  render(withClient(<ExportTrail run={run} filters={{}} />));
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  await waitFor(() =>
    expect(screen.getByText(/Only admins can export the audit trail/)).toBeTruthy(),
  );
  expect(screen.getByText(/Ask an admin to export it/)).toBeTruthy();
});
