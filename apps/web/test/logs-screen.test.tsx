import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type * as React from "react";
import { LogsScreen } from "@/features/logs/logs-screen";
import { renderInRouter } from "./router";

// The logs screen with an empty history: its live tail must open once and stay open while the screen re-renders.
// The WebSocket constructor records each socket the tail opens; no other request may be made.
afterEach(cleanup);

const HOUR_MS = 60 * 60 * 1000;
const scope = {
  orgId: "o1",
  project: { id: "p1", orgId: "o1", name: "Checkout", slug: "checkout" },
  env: { id: "e1", projectId: "p1", name: "production" },
  service: { id: "svc_1", name: "checkout-api" },
} as never;

test("the live tail is not reopened when the screen re-renders with an empty history @002-web @FR-014", async () => {
  const realNow = Date.now;
  const realFetch = globalThis.fetch;
  const realWebSocket = globalThis.WebSocket;
  const sockets: string[] = [];
  const unexpected: string[] = [];
  // A fixed clock makes the history window known, so the seeded history query is the one the screen reads.
  const fixedNow = Date.UTC(2026, 10, 28, 12, 0, 0);
  const since = new Date(fixedNow - HOUR_MS).toISOString();
  try {
    Date.now = () => fixedNow;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      unexpected.push(String(input));
      throw new TypeError("unexpected fetch in this test");
    }) as unknown as typeof fetch;
    globalThis.WebSocket = class FakeSocket {
      constructor(url: string | URL) {
        sockets.push(String(url));
      }
      addEventListener() {}
      removeEventListener() {}
      send() {}
      close() {}
    } as unknown as typeof WebSocket;

    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false, refetchOnMount: false } },
    });
    client.setQueryData(["session"], {
      user: { id: "u1", twoFactorEnabled: true },
      session: { id: "s1" },
    });
    client.setQueryData(["logs.query", "svc_1", undefined, undefined, since], []);
    // The service shell (tabs and header actions) reads the running operation and the caller's role.
    client.setQueryData(["operation.list", "svc_1"], []);
    client.setQueryData(["member.list", "org", "o1"], []);
    client.setQueryData(["member.list", "project", "p1"], []);
    const ui: React.ReactNode = (
      <QueryClientProvider client={client}>
        <LogsScreen scope={scope} />
      </QueryClientProvider>
    );
    await renderInRouter(ui, "/p/checkout/production/checkout-api/logs");
    await waitFor(() => expect(sockets.length).toBe(1));

    // A state change re-renders the screen. A later clock must not change the tail's start.
    await new Promise((resolve) => setTimeout(resolve, 5));
    fireEvent.change(screen.getByLabelText("Search lines"), { target: { value: "x" } });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(sockets.length).toBe(1);
    expect(unexpected).toEqual([]);
  } finally {
    Date.now = realNow;
    globalThis.fetch = realFetch;
    globalThis.WebSocket = realWebSocket;
  }
});
