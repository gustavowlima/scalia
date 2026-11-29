import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type * as React from "react";
import { DashboardBody } from "@/features/dashboard/dashboard-screen";
import { renderInRouter } from "./router";

// SC-002 (second part): screens that read through react-query render from a seeded cache, and the states that come
// from a form or a refusal. Split from states.test.tsx to keep each file under 1000 lines (AGENTS.md).

afterEach(cleanup);

// A request this file does not answer on purpose is recorded and fails its test, naming the URL. Without this the
// RPC client reaches localhost:5173, gets ECONNREFUSED, and the screen quietly shows its error state.
// A stream the test did not open fails the same way: the socket constructor records its URL and throws, so the RPC
// client reports it instead of retrying a real connection. A test that needs a socket provides its own fake.
const realFetch = globalThis.fetch;
const realWebSocket = globalThis.WebSocket;
let unexpected: string[] = [];
beforeEach(() => {
  unexpected = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    unexpected.push(url);
    throw new TypeError(`unexpected fetch in this test: ${url}`);
  }) as unknown as typeof fetch;
  globalThis.WebSocket = class UnexpectedWebSocket {
    constructor(url: string | URL) {
      unexpected.push(`WebSocket ${String(url)}`);
      throw new TypeError(`unexpected WebSocket in this test: ${String(url)}`);
    }
  } as unknown as typeof WebSocket;
});
afterEach(() => {
  // The originals come back even when cleanup or the check throws, so the guard never leaks into a later test.
  try {
    cleanup();
    if (unexpected.length > 0) {
      throw new Error(`request(s) not answered by this test: ${unexpected.join(", ")}`);
    }
  } finally {
    globalThis.fetch = realFetch;
    globalThis.WebSocket = realWebSocket;
  }
});

const refusal = (tag: string, cause: string, fix: string) => ({ tag, cause, fix });

// ---- Screens that read through react-query: the cache is seeded with the same keys the screen reads, and refetching is
// off, so each screen renders the state it is given without the RPC client.
const seededClient = (entries: ReadonlyArray<readonly [readonly unknown[], unknown]>) => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false, refetchOnMount: false } },
  });
  for (const [key, value] of entries) client.setQueryData(key as never, value as never);
  return client;
};
const inClient = (client: QueryClient, ui: React.ReactNode) => (
  <QueryClientProvider client={client}>{ui}</QueryClientProvider>
);

// S04 Projetos: a slug another project already has is named on the slug field, with the server's fix.
test("S04 slug taken: the server's refusal is shown on the slug field @002-web @SC-002", async () => {
  const { NewProjectFlow } = await import("@/features/new-project/new-project-flow");
  const api = {
    createProject: async () => {
      throw refusal("SlugTaken", "The slug checkout is already used.", "Pick another slug.");
    },
    createEnvironment: async () => ({ id: "e1" }),
    createService: async () => ({ id: "s1" }),
    deploy: async () => ({ id: "op1", phase: "pending" }),
    watchOperation: () => () => {},
  };
  await renderInRouter(<NewProjectFlow api={api as never} orgId="o1" canCreate />);
  fireEvent.change(screen.getByLabelText("Image"), {
    target: { value: `registry.local/web@sha256:${"a".repeat(64)}` },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "Checkout" } });
  fireEvent.change(screen.getByLabelText("Health check path"), { target: { value: "/health" } });
  fireEvent.click(screen.getByRole("button", { name: "Deploy" }));
  await waitFor(() => expect(document.body.textContent).toContain("Pick another slug."));
});

// S04: a slug outside 3 to 40 lowercase letters, digits or hyphens blocks Deploy and says why.
test("S04 invalid slug: the rule is listed and Deploy stays blocked @002-web @SC-002", async () => {
  const { NewProjectFlow } = await import("@/features/new-project/new-project-flow");
  await renderInRouter(<NewProjectFlow api={{} as never} orgId="o1" canCreate />);
  fireEvent.change(screen.getByLabelText("Image"), {
    target: { value: `registry.local/web@sha256:${"a".repeat(64)}` },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "A B" } });
  expect(document.body.textContent).toContain(
    "Give the project a slug of 3 to 40 lowercase letters, digits or hyphens.",
  );
  expect((screen.getByRole("button", { name: "Deploy" }) as HTMLButtonElement).disabled).toBe(true);
});

// S07 New project: the server refuses the image as a tag; the cause and fix from the server are shown.
test("S07 image not a digest, from the new project flow: the server's refusal is shown @002-web @SC-002", async () => {
  const { NewProjectFlow } = await import("@/features/new-project/new-project-flow");
  const api = {
    createProject: async () => ({ id: "p1", slug: "checkout" }),
    createEnvironment: async () => ({ id: "e1" }),
    createService: async () => ({ id: "s1" }),
    deploy: async () => {
      throw refusal(
        "ImageNotDigest",
        "The image is a tag, not a digest.",
        "Use the sha256 digest of the image.",
      );
    },
    watchOperation: () => () => {},
  };
  await renderInRouter(<NewProjectFlow api={api as never} orgId="o1" canCreate />);
  fireEvent.change(screen.getByLabelText("Image"), {
    target: { value: `registry.local/web@sha256:${"b".repeat(64)}` },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "Checkout" } });
  fireEvent.change(screen.getByLabelText("Health check path"), { target: { value: "/health" } });
  fireEvent.click(screen.getByRole("button", { name: "Deploy" }));
  await waitFor(() =>
    expect(document.body.textContent).toContain("Use the sha256 digest of the image."),
  );
});

// S03 Conta e segurança: no second factor yet, so the card says it is off and offers the set-up.
test("S03 two-factor not set up: the card says it is off and offers Set up @002-web @SC-002", async () => {
  const { SecurityScreen } = await import("@/features/account/security-screen");
  const client = seededClient([
    [["session"], { user: { id: "u1", twoFactorEnabled: false }, session: { id: "s1" } }],
    [["account"], { name: "Ana", email: "ana@example.test", twoFactorEnabled: false }],
    [["account", "sessions"], []],
  ]);
  await renderInRouter(inClient(client, <SecurityScreen />), "/account/security");
  expect(document.body.textContent).toContain("Not on. Turn it on to sign in to Scalia.");
  expect(screen.getByRole("button", { name: "Set up" })).toBeTruthy();
});

// S12 Armazenamento: no bucket connected yet, so the screen names the next action and why.
test("S12 storage empty: no bucket yet, and databases need one first @002-web @SC-002", async () => {
  const { BackupDestination } = await import("@/features/settings/backup-destination");
  const client = seededClient([
    [["session"], { user: { id: "u1", twoFactorEnabled: true }, session: { id: "s1" } }],
    [["member.list", "org", "o1"], []],
    [["storage.list", "o1"], []],
  ]);
  await renderInRouter(inClient(client, <BackupDestination orgId="o1" />), "/settings/storage");
  expect(screen.getByText("No backup bucket yet")).toBeTruthy();
  expect(document.body.textContent).toContain("Databases cannot be created without one.");
});

// S11 Segredos: a project with no secrets names the next action, Add a secret.
test("S11 secrets empty: names the next action and what a secret is for @002-web @SC-002", async () => {
  const { SecretsScreen } = await import("@/features/secrets/secrets-screen");
  const project = { id: "p1", orgId: "o1", name: "Checkout", slug: "checkout" };
  const client = seededClient([
    [["session"], { user: { id: "u1", twoFactorEnabled: true }, session: { id: "s1" } }],
    [["member.list", "org", "o1"], []],
    [["member.list", "project", "p1"], []],
    [["env.list", "p1"], []],
    [["secret.list", "project", "p1"], []],
    [["secret.list", "org", "o1"], []],
  ]);
  await renderInRouter(
    inClient(client, <SecretsScreen orgId="o1" project={project as never} />),
    "/p/checkout/secrets",
  );
  expect(screen.getByText("No secrets yet")).toBeTruthy();
  expect(document.body.textContent).toContain("Store a value once and services read it at start.");
});

// Dashboard: projects are listed but none has deployed yet.
test("Dashboard without deploys: the recent deploys section says there are none yet @002-web @SC-002", async () => {
  await renderInRouter(
    <DashboardBody
      summary={{ services: 1, healthy: 0, alerts: 0, servers: 0 }}
      entries={[
        {
          project: { id: "p1", orgId: "o1", name: "Checkout", slug: "checkout" },
          envs: [],
        } as never,
      ]}
    />,
  );
  expect(document.body.textContent).toContain("No deploys yet.");
});

// S03: the panel refuses the set-up (500). The screen says the change did not go through and what to do, nothing more.
test("S03 set-up failed: the refusal says the change did not go through, and to try again @002-web @SC-002", async () => {
  const { SecurityScreen } = await import("@/features/account/security-screen");
  // Only the set-up call is answered (500). Any other request goes to the beforeEach guard, which fails the test.
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes("/api/auth/two-factor/enable")
      ? new Response("", { status: 500 })
      : original(input, init)) as unknown as typeof fetch;
  try {
    const client = seededClient([
      [["session"], { user: { id: "u1", twoFactorEnabled: false }, session: { id: "s1" } }],
      [["account"], { name: "Ana", email: "ana@example.test", twoFactorEnabled: false }],
      [["account", "sessions"], []],
    ]);
    await renderInRouter(inClient(client, <SecurityScreen />), "/account/security");
    fireEvent.click(screen.getByRole("button", { name: "Set up" }));
    fireEvent.change(screen.getByLabelText("Your password"), {
      target: { value: "correct-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(document.body.textContent).toContain("The change did not go through."),
    );
    expect(document.body.textContent).toContain("Try again in a moment.");
  } finally {
    globalThis.fetch = original;
  }
});
