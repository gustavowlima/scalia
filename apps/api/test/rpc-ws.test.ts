import { expect, test } from "bun:test";
import { PANEL_ORIGIN, seededStore, serve } from "./support/web-rpc";

// Resolves "open" or "refused" for one WebSocket handshake on /rpc/ws (FR-005).
const handshake = (base: string, headers: Record<string, string>) =>
  new Promise<"open" | "refused">((resolve) => {
    // Bun's WebSocket accepts request headers as a second argument.
    const ws = new WebSocket(`${base.replace("http", "ws")}/rpc/ws`, { headers } as never);
    ws.onopen = () => {
      ws.close();
      resolve("open");
    };
    ws.onerror = () => resolve("refused");
    ws.onclose = () => resolve("refused");
  });

test("the stream channel opens with a valid session and the panel origin @002-web @FR-005", async () => {
  const { base, dispose } = await serve(await seededStore());
  try {
    expect(await handshake(base, { authorization: "Bearer tok-owner", origin: PANEL_ORIGIN })).toBe(
      "open",
    );
  } finally {
    await dispose();
  }
});

test("the stream channel is refused without a session @002-web @FR-005", async () => {
  const { base, dispose } = await serve(await seededStore());
  try {
    expect(await handshake(base, { origin: PANEL_ORIGIN })).toBe("refused");
  } finally {
    await dispose();
  }
});

test("the stream channel is refused from a foreign Origin @002-web @FR-005", async () => {
  const { base, dispose } = await serve(await seededStore());
  try {
    expect(
      await handshake(base, { authorization: "Bearer tok-owner", origin: "https://evil.example" }),
    ).toBe("refused");
  } finally {
    await dispose();
  }
});
