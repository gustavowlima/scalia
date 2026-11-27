import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpServer, BunServices } from "@effect/platform-bun";
import { Effect, type FileSystem, Layer, ManagedRuntime, type Path, Schema } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import { PlatError } from "@/client";
import { readConfig, writeConfig } from "@/config";
import { callPanel } from "@/rpc-client";

const TOKEN = "config-token-123";

// A tiny RPC group stands in for the panel contract: the wire protocol is the same, the procedures are not.
const Ping = Rpc.make("ping", {
  payload: Schema.Struct({ n: Schema.Int }),
  success: Schema.Int,
});
const TestGroup = RpcGroup.make(Ping);

const callPing = (timeout?: number) =>
  callPanel(
    TestGroup,
    (client) => client.ping({ n: 41 }),
    timeout === undefined ? {} : { timeout },
  );

// Same shape as the API's default-deny middleware: no valid bearer token, no procedure runs.
const requireBearer = HttpRouter.middleware((app) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.authorization === `Bearer ${TOKEN}`) {
      return yield* app;
    }
    return HttpServerResponse.jsonUnsafe(
      {
        _tag: "Unauthenticated",
        cause: "The request has no valid bearer token.",
        fix: "Send a valid token.",
      },
      { status: 401 },
    );
  }),
).layer;

const pingServer = HttpRouter.serve(
  RpcServer.layerHttp({ group: TestGroup, path: "/rpc", protocol: "http" }).pipe(
    Layer.provide(TestGroup.toLayer({ ping: ({ n }) => Effect.succeed(n + 1) })),
    Layer.provide(RpcSerialization.layerJson),
    Layer.provide(requireBearer),
  ),
  { disableLogger: true },
).pipe(Layer.provideMerge(BunHttpServer.layer({ port: 0 })));

type FilesEffect<A, E> = Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>;

const runWithFiles = <A, E>(effect: FilesEffect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)));

const failureOf = <A>(effect: FilesEffect<A, PlatError>) => runWithFiles(Effect.flip(effect));

const modeOf = (path: string) => statSync(path).mode & 0o777;

describe("panel rpc client", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "scalia-rpc-"));
    process.env.SCALIA_CONFIG_DIR = dir;
    Reflect.deleteProperty(process.env, "SCALIA_PANEL_URL");
    Reflect.deleteProperty(process.env, "SCALIA_PANEL_TOKEN");
  });

  afterEach(() => {
    Reflect.deleteProperty(process.env, "SCALIA_CONFIG_DIR");
    Reflect.deleteProperty(process.env, "SCALIA_PANEL_URL");
    Reflect.deleteProperty(process.env, "SCALIA_PANEL_TOKEN");
    rmSync(dir, { recursive: true, force: true });
  });

  test("explains how to set a panel URL when none is configured", async () => {
    const error = await failureOf(callPing());

    expect(error).toBeInstanceOf(PlatError);
    expect(error.message).toContain("no panel URL is configured");
    expect(error.fix).toContain("scalia login");
    expect(error.fix).toContain("SCALIA_PANEL_URL");
  });

  test("a refused connection becomes a typed transport error without a stack trace", async () => {
    const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const url = `http://127.0.0.1:${closed.port}`;
    closed.stop(true);
    await runWithFiles(writeConfig({ panelUrl: url, panelToken: TOKEN }));

    const error = await failureOf(callPing());

    expect(error.message).toBe("could not reach the panel");
    expect(typeof error.cause).toBe("string");
    expect(String(error.cause)).toContain(url);
    expect(String(error.cause)).not.toMatch(/\n\s+at /);
    expect(error.fix).toContain("reach");
  });

  test("reads the token from the config file, never from the environment", async () => {
    const seen: Array<string | null> = [];
    const stub = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        seen.push(request.headers.get("authorization"));
        return new Response("", { status: 401 });
      },
    });
    try {
      await runWithFiles(writeConfig({ panelUrl: `http://127.0.0.1:${stub.port}` }));
      Bun.env.SCALIA_PANEL_TOKEN = "env-token-must-be-ignored";

      const error = await failureOf(callPing());

      // Without a stored token no request leaves the VM, so the env value was never sent.
      expect(error.message).toBe("not logged in to the panel");
      expect(seen).toEqual([]);
    } finally {
      stub.stop(true);
    }

    const withToken = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        seen.push(request.headers.get("authorization"));
        return new Response("", { status: 401 });
      },
    });
    try {
      await runWithFiles(
        writeConfig({ panelUrl: `http://127.0.0.1:${withToken.port}`, panelToken: TOKEN }),
      );

      const error = await failureOf(callPing());

      expect(error.message).toBe("not logged in to the panel");
      expect(error.fix).toContain("scalia login");
      expect(seen).toEqual([`Bearer ${TOKEN}`]);
    } finally {
      withToken.stop(true);
    }
  });

  test("writing the token keeps config.json at mode 0600", async () => {
    await runWithFiles(writeConfig({ panelUrl: "https://panel.example.test", panelToken: TOKEN }));

    const config = await runWithFiles(readConfig);

    expect(config.panelToken).toBe(TOKEN);
    expect(modeOf(join(dir, "config.json"))).toBe(0o600);
  });

  test("a silent panel fails with a timeout error", async () => {
    const silent = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Promise<Response>(() => {}),
    });
    try {
      await runWithFiles(
        writeConfig({ panelUrl: `http://127.0.0.1:${silent.port}`, panelToken: TOKEN }),
      );

      const error = await failureOf(callPing(100));

      expect(error.message).toBe("the panel did not answer in time");
      expect(error.fix).toContain("reachable");
    } finally {
      silent.stop(true);
    }
  });

  test("calls an Effect RPC server with the stored bearer token", async () => {
    const runtime = ManagedRuntime.make(pingServer);
    try {
      const server = await runtime.runPromise(HttpServer.HttpServer);
      if (server.address._tag === "UnixPathAddress") {
        throw new Error("The test server must listen on TCP.");
      }
      const url = `http://127.0.0.1:${server.address.port}`;

      await runWithFiles(writeConfig({ panelUrl: url, panelToken: TOKEN }));
      const result = await runWithFiles(callPing());
      expect(result).toBe(42);

      await runWithFiles(writeConfig({ panelUrl: url, panelToken: "wrong-token" }));
      const error = await failureOf(callPing());
      expect(error.message).toBe("not logged in to the panel");
    } finally {
      await runtime.dispose();
    }
  });
});
