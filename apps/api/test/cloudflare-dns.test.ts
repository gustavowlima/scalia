import { afterAll, beforeEach, expect, test } from "bun:test";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { cloudflareDnsProvider } from "@/domains/cloudflare-dns";

// T043 (decision 2026-11-29: Cloudflare): the DNS-01 records of the wildcard certificate go through the Cloudflare API. A fake
// Cloudflare answers the API's envelope ({ success, errors, result }); the adapter finds the zone by the record name's suffixes,
// creates the TXT record once, removes only the value it is asked to, and never puts the token in a refusal.
const TOKEN = "cf-test-token-0123456789abcdef";
type Rec = { id: string; name: string; type: string; content: string };
const seen: Array<{ method: string; path: string; auth: string | null; body?: unknown }> = [];
let records: Rec[] = [];
let failCreate = false;

const envelope = (result: unknown, success = true, errors: unknown[] = []) =>
  Response.json({ success, errors, messages: [], result });

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    const body = request.method === "POST" ? await request.json() : undefined;
    seen.push({
      method: request.method,
      path: `${url.pathname}${url.search}`,
      auth: request.headers.get("authorization"),
      body,
    });
    if (url.pathname === "/client/v4/zones")
      return envelope(
        url.searchParams.get("name") === "example.com"
          ? [{ id: "zone-1", name: "example.com" }]
          : [],
      );
    const recordsPath = "/client/v4/zones/zone-1/dns_records";
    if (url.pathname === recordsPath && request.method === "GET")
      return envelope(
        records.filter(
          (r) => r.type === url.searchParams.get("type") && r.name === url.searchParams.get("name"),
        ),
      );
    if (url.pathname === recordsPath && request.method === "POST") {
      if (failCreate)
        return envelope(null, false, [{ code: 81057, message: "Record already exists." }]);
      const created = { ...(body as Omit<Rec, "id">), id: `rec-${records.length + 1}` };
      records.push(created);
      return envelope(created);
    }
    if (url.pathname.startsWith(`${recordsPath}/`) && request.method === "DELETE") {
      const id = url.pathname.split("/").at(-1);
      records = records.filter((r) => r.id !== id);
      return envelope({ id });
    }
    return envelope(null, false, [{ code: 7003, message: "No route" }]);
  },
});
afterAll(() => server.stop(true));
beforeEach(() => {
  seen.length = 0;
  records = [];
  failCreate = false;
});

const provider = () =>
  cloudflareDnsProvider({ token: TOKEN, api: `http://127.0.0.1:${server.port}/client/v4` }).pipe(
    Effect.provide(FetchHttpClient.layer),
  );
const NAME = "_acme-challenge.apps.example.com";

test("setTxt finds the zone by the name's suffix and creates the TXT record once, with the bearer token", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const dns = yield* provider();
      yield* dns.setTxt(NAME, "value-1");
      yield* dns.setTxt(NAME, "value-1");
    }),
  );
  expect(records.map((r) => [r.name, r.type, r.content.replaceAll('"', "")])).toEqual([
    [NAME, "TXT", "value-1"],
  ]);
  // The zone lookup walks from the longest suffix: apps.example.com is not a zone, example.com is.
  expect(seen.filter((s) => s.path.startsWith("/client/v4/zones?")).map((s) => s.path)).toContain(
    "/client/v4/zones?name=example.com",
  );
  expect(seen.every((s) => s.auth === `Bearer ${TOKEN}`)).toBe(true);
  expect(seen.filter((s) => s.method === "POST").length).toBe(1);
});

test("removeTxt deletes only the record with the given value", async () => {
  records = [
    { id: "a", name: NAME, type: "TXT", content: '"keep"' },
    { id: "b", name: NAME, type: "TXT", content: '"drop"' },
  ];
  await Effect.runPromise(
    Effect.gen(function* () {
      const dns = yield* provider();
      yield* dns.removeTxt(NAME, "drop");
    }),
  );
  expect(records.map((r) => r.id)).toEqual(["a"]);
});

test("a refusal from Cloudflare is a DnsProviderFailed with its message and a fix, and never the token", async () => {
  failCreate = true;
  const error = await Effect.runPromise(
    Effect.gen(function* () {
      const dns = yield* provider();
      return yield* Effect.flip(dns.setTxt(NAME, "value-1"));
    }),
  );
  expect(error._tag).toBe("DnsProviderFailed");
  expect(error.cause).toContain("Record already exists.");
  expect(error.fix.length).toBeGreaterThan(0);
  expect(`${error.cause} ${error.fix}`).not.toContain(TOKEN);
});

test("a name under no zone the token can see is refused with the cause and fix", async () => {
  const error = await Effect.runPromise(
    Effect.gen(function* () {
      const dns = yield* provider();
      return yield* Effect.flip(dns.setTxt("_acme-challenge.other.test", "v"));
    }),
  );
  expect(error.cause).toContain("other.test");
  expect(error.fix).toContain("Zone");
});
