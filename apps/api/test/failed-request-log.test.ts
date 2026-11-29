import { expect, test } from "bun:test";
import { Effect, Logger } from "effect";
import { HttpServerResponse } from "effect/http";
import { logFailedRequests } from "@/server";

// Bug silent-http-500: the request logger is off, so a request that failed was answered 500 with no trace in the journal.
const logged = async (app: Effect.Effect<HttpServerResponse.HttpServerResponse, unknown>) => {
  const lines: string[] = [];
  const capture = Logger.make(({ message, cause }) => {
    lines.push(`${String(message)} ${String(cause)}`);
  });
  await Effect.runPromise(
    logFailedRequests(app as never).pipe(
      Effect.exit,
      Effect.provide(Logger.layer([capture])),
    ) as Effect.Effect<unknown>,
  );
  return lines;
};

test("a request that dies is logged with its cause, and one that succeeds is not", async () => {
  const died = await logged(Effect.die(new Error("vm insert failed")));
  expect(
    died.some((line) => line.includes("HTTP request failed") && line.includes("vm insert failed")),
  ).toBe(true);
  expect(await logged(Effect.succeed(HttpServerResponse.empty({ status: 200 })))).toEqual([]);
});

// The client closed the connection before the answer (status 499, a CLI that stopped waiting): not a failure of the panel.
test("a request the client abandoned is not logged as a failure", async () => {
  expect(await logged(Effect.fail(HttpServerResponse.empty({ status: 499 })))).toEqual([]);
});
