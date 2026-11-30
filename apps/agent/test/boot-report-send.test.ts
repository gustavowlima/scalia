import { afterEach, expect, test } from "bun:test";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { mtlsHttpClient, panelTrustHttpClient, sendBootReport } from "@/net/boot-report";
import type { LinkTls } from "@/net/identity";
import { fakeLink } from "./support/fake-link";

const os = { id: "ubuntu", version: "24.04", kernel: "6.8.0-48-generic" };
const hardware = { kvm: true, vtpm: false, cpus: 4, memoryMb: 8192, diskMb: 40000 };
const tls: LinkTls = {
  cert: "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
  key: "-----BEGIN PRIVATE KEY-----\nBBBB\n-----END PRIVATE KEY-----\n",
};

type Seen = { readonly url: string; readonly init: RequestInit & { tls?: unknown } };
const original = globalThis.fetch;

// Replaces the global fetch for one test: each call is recorded and answered with the status given.
const answerWith = (status: number, body: unknown = { state: "ready" }) => {
  const seen: Seen[] = [];
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    },
    { preconnect: original.preconnect },
  );
  return seen;
};

afterEach(() => {
  globalThis.fetch = original;
});

test("the boot report posts the OS digest and the host facts to the panel, over the link's certificate", async () => {
  const seen = answerWith(200);
  const { link } = fakeLink({ host: { os, hardware } });
  const reply = await Effect.runPromise(
    sendBootReport({ panelUrl: "https://panel.test:8443", link }).pipe(
      Effect.provide(mtlsHttpClient(tls)),
    ),
  );
  expect(reply).toEqual({ state: "ready" });
  expect(seen.length).toBe(1);
  const [call] = seen;
  expect(call?.url).toBe("https://panel.test:8443/agent/boot-report");
  expect(call?.init.method).toBe("POST");
  // T047 adds the versions and the boot time; a probe without facts sends null for each.
  expect(JSON.parse(String(call?.init.body))).toEqual({
    os,
    ...hardware,
    versions: { agent: "0.0.0", edge: null, docker: null },
    bootedAt: null,
  });
  expect(call?.init.tls).toEqual({ cert: tls.cert, key: tls.key });
});

test("a host that reports an operating system the contract refuses sends nothing", async () => {
  const seen = answerWith(200);
  const { link } = fakeLink({ host: { os: { ...os, id: "Not An Id" }, hardware } });
  const refused = await Effect.runPromise(
    sendBootReport({ panelUrl: "https://panel.test:8443", link }).pipe(
      Effect.provide(mtlsHttpClient(tls)),
      Effect.flip,
    ),
  );
  expect(refused.kind).toBe("invalid-report");
  expect(refused.fix.length).toBeGreaterThan(0);
  expect(seen).toEqual([]);
});

test("a panel that refuses the report gives a transport refusal with a fix", async () => {
  answerWith(409, { cause: "unknown VM", fix: "register the VM" });
  const { link } = fakeLink({ host: { os, hardware } });
  const refused = await Effect.runPromise(
    sendBootReport({ panelUrl: "https://panel.test:8443", link }).pipe(
      Effect.provide(mtlsHttpClient(tls)),
      Effect.flip,
    ),
  );
  expect(refused.kind).toBe("transport");
  expect(refused.cause).toContain("did not accept the boot report");
  expect(refused.fix.length).toBeGreaterThan(0);
});

// The agent runs the report under an outer HTTP client (main.ts provides one above the sync link). The mTLS client must still
// present the link's certificate for the request, so the outer client's default fetch cannot take the request over.
test("under an outer fetch client, the boot report still presents the link's certificate", async () => {
  const seen = answerWith(200);
  const { link } = fakeLink({ host: { os, hardware } });
  await Effect.runPromise(
    sendBootReport({ panelUrl: "https://panel.test:8443", link }).pipe(
      Effect.provide(mtlsHttpClient(tls)),
      Effect.provide(FetchHttpClient.layer),
    ),
  );
  expect(seen.length).toBe(1);
  expect(seen[0]?.init.tls).toEqual({ cert: tls.cert, key: tls.key });
});

// Bug registration-panel-ca: the registration went out with the default client, which trusts only the system store, while the
// link trusted SCALIA_PANEL_CA_FILE. With the panel's private CA (panel-trust.pem) a new VM never registered (transport error).
// The registration client trusts the same CA the link does.
test("the panel trust client hands the panel's CA to fetch, so a registration reaches a panel with a private CA", async () => {
  const seen = answerWith(200, { ok: true });
  const ca = "-----BEGIN CERTIFICATE-----\nCCCC\n-----END CERTIFICATE-----\n";
  await Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      yield* client.get("https://panel.example.test:8443/agent/register");
    }).pipe(Effect.provide(panelTrustHttpClient(ca)), Effect.scoped),
  );
  expect(seen[0]?.init.tls).toEqual({ ca });
});

// Bug orphan-replicas-after-reenroll: the report names the replicas the host runs, so the panel stops what it never placed here.
test("the boot report names the replicas the host runs", async () => {
  const seen = answerWith(200);
  const { link } = fakeLink({
    host: { os, hardware },
    replicas: [{ id: "old-1", image: "registry.test/app@sha256:aa" }],
  });
  await Effect.runPromise(
    sendBootReport({ panelUrl: "https://panel.test:8443", link }).pipe(
      Effect.provide(mtlsHttpClient(tls)),
    ),
  );
  expect(JSON.parse(String(seen[0]?.init.body)).replicas).toEqual(["old-1"]);
});
