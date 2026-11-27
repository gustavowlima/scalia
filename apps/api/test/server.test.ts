import { expect, test } from "bun:test";
import { ManagedRuntime } from "effect";
import { HttpServer } from "effect/http";
import { makeServerLayer } from "@/server";

test("API server answers health, rejects unauthenticated RPC, and shuts down", async () => {
  const runtime = ManagedRuntime.make(makeServerLayer(0));
  let base = "";
  try {
    const server = await runtime.runPromise(HttpServer.HttpServer);
    if (server.address._tag === "UnixPathAddress") {
      throw new Error("The test server must listen on TCP; check makeServerLayer.");
    }
    base = `http://127.0.0.1:${server.address.port}`;

    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);

    const rpc = await fetch(`${base}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "[]",
    });
    expect(rpc.status).toBe(401);
    const body = (await rpc.json()) as { _tag: string };
    expect(body._tag).toBe("Unauthenticated");
  } finally {
    await runtime.dispose();
  }

  await expect(fetch(`${base}/health`)).rejects.toThrow();
});
