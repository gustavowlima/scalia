import { expect, test } from "bun:test";
import { healthStatus } from "@/reconcile/health";
import type { ProbeRefusal, ProbeSample, ProbeTarget } from "@/reconcile/probe";
import { probeHttp } from "@/reconcile/probe";
import type { Result } from "@/reconcile/types";

const target: ProbeTarget = { ip: "10.96.0.5", port: 8080, path: "/health" };
const clock = () => 1000;

// Records every call so tests can prove what was (or was not) requested.
const fakeFetch = (respond: () => Promise<Response>) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  };
  return { fetch, calls };
};

const sampleOf = (result: Result<ProbeSample, ProbeRefusal>): ProbeSample => {
  if (!result.ok) throw new Error(`expected a sample, got refusal: ${result.error.cause}`);
  return result.value;
};

test("a 200 response is an ok sample with its status", async () => {
  const fake = fakeFetch(async () => new Response("secret body", { status: 200 }));
  const sample = sampleOf(await probeHttp(target, { now: clock, fetch: fake.fetch }));
  expect(sample).toEqual({ at: 1000, ok: true, status: 200 });
  expect(fake.calls[0]?.url).toBe("http://10.96.0.5:8080/health");
});

test("any 2xx status is ok, not only 200", async () => {
  const fake = fakeFetch(async () => new Response(null, { status: 204 }));
  const sample = sampleOf(await probeHttp(target, { now: clock, fetch: fake.fetch }));
  expect(sample.ok).toBe(true);
});

test("a 500 response is a failed sample with reason status", async () => {
  const fake = fakeFetch(async () => new Response(null, { status: 500 }));
  const sample = sampleOf(await probeHttp(target, { now: clock, fetch: fake.fetch }));
  expect(sample).toEqual({ at: 1000, ok: false, status: 500, reason: "status" });
});

test("an abort error is a failed sample with reason timeout", async () => {
  for (const name of ["TimeoutError", "AbortError"]) {
    const fake = fakeFetch(async () => {
      throw new DOMException("aborted", name);
    });
    const sample = sampleOf(await probeHttp(target, { now: clock, fetch: fake.fetch }));
    expect(sample).toEqual({ at: 1000, ok: false, status: null, reason: "timeout" });
  }
});

test("a connection error is a failed sample with reason connection", async () => {
  const fake = fakeFetch(async () => {
    throw new TypeError("Unable to connect");
  });
  const sample = sampleOf(await probeHttp(target, { now: clock, fetch: fake.fetch }));
  expect(sample).toEqual({ at: 1000, ok: false, status: null, reason: "connection" });
});

test("the replica range boundaries are inside, the addresses just outside are refused without a fetch", async () => {
  const inside = ["10.96.0.0", "10.111.255.255"];
  const outside = [
    "10.95.255.255",
    "10.112.0.0",
    "10.200.0.1",
    "192.168.1.10",
    "127.0.0.1",
    "10.96.0.256",
    "010.96.0.1",
    "10.96.0",
    "example.com",
  ];
  for (const ip of inside) {
    const fake = fakeFetch(async () => new Response(null, { status: 200 }));
    const result = await probeHttp({ ...target, ip }, { now: clock, fetch: fake.fetch });
    expect(result.ok).toBe(true);
    expect(fake.calls.length).toBe(1);
  }
  for (const ip of outside) {
    const fake = fakeFetch(async () => new Response(null, { status: 200 }));
    const result = await probeHttp({ ...target, ip }, { now: clock, fetch: fake.fetch });
    expect(result).toEqual({
      ok: false,
      error: { kind: "target", cause: expect.any(String), fix: expect.any(String) },
    });
    expect(fake.calls.length).toBe(0);
  }
});

test("a redirect is not followed: fetch gets redirect manual and a 3xx is a failed status sample", async () => {
  const fake = fakeFetch(
    async () =>
      new Response(null, { status: 302, headers: { location: "http://10.96.0.9:8080/" } }),
  );
  const sample = sampleOf(await probeHttp(target, { now: clock, fetch: fake.fetch }));
  expect(sample).toEqual({ at: 1000, ok: false, status: 302, reason: "status" });
  expect(fake.calls.length).toBe(1);
  expect(fake.calls[0]?.init.redirect).toBe("manual");
});

test("timeouts outside 100..30000 are refused without a fetch", async () => {
  for (const timeoutMs of [99, 30001, Number.NaN]) {
    const fake = fakeFetch(async () => new Response(null, { status: 200 }));
    const result = await probeHttp(target, { now: clock, timeoutMs, fetch: fake.fetch });
    expect(result).toEqual({
      ok: false,
      error: { kind: "timeout", cause: expect.any(String), fix: expect.any(String) },
    });
    expect(fake.calls.length).toBe(0);
  }
});

test("three ok samples make healthStatus healthy", async () => {
  const fake = fakeFetch(async () => new Response(null, { status: 200 }));
  const samples = await Promise.all(
    [100, 200, 300].map((at) =>
      probeHttp(target, { now: () => at, fetch: fake.fetch }).then(sampleOf),
    ),
  );
  expect(healthStatus(samples, { threshold: 3, windowMs: 1000 }, 300)).toBe("healthy");
});
