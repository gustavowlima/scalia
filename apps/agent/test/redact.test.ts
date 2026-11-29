import { expect, test } from "bun:test";
import { Effect } from "effect";
import { Redactor, redact } from "@/exec/redact";

test("exact secret values are replaced wherever they appear", () => {
  const result = redact("user=alice pass=hunter22hunter22 again hunter22hunter22", [
    "hunter22hunter22",
  ]);
  expect(result.text).toBe("user=alice pass=[REDACTED] again [REDACTED]");
  expect(result.shortSecretsSkipped).toBe(0);
});

test("longest secret is replaced first so an overlapping shorter one cannot leave a fragment", () => {
  const result = redact("token=abcdefghij", ["abcdef", "abcdefghij"]);
  expect(result.text).toBe("token=[REDACTED]");
});

test("secrets shorter than 6 characters are not matched and are counted", () => {
  const result = redact("code=abc and abcdef", ["abc", "xy", "abcdef"]);
  expect(result.text).toBe("code=abc and [REDACTED]");
  expect(result.shortSecretsSkipped).toBe(2);
});

test("duplicate secrets are handled once", () => {
  const result = redact("v=secret-value", ["secret-value", "secret-value"]);
  expect(result.text).toBe("v=[REDACTED]");
});

test("AWS access key IDs are replaced without a configured secret", () => {
  const result = redact("key AKIAIOSFODNN7EXAMPLE used", []);
  expect(result.text).toBe("key [REDACTED] used");
});

test("a short AWS-looking string that is not 16 characters after AKIA is left alone", () => {
  const result = redact("AKIA123 stays", []);
  expect(result.text).toBe("AKIA123 stays");
});

test("Bearer tokens keep the scheme and lose the token", () => {
  const result = redact("authorization: Bearer abc.def-ghi_jkl+mno/pqr==", []);
  expect(result.text).toBe("authorization: Bearer [REDACTED]");
});

test("a full PEM private key block on one line is reduced to a marker", () => {
  const line = "key=-----BEGIN RSA PRIVATE KEY-----MIIEabc123-----END RSA PRIVATE KEY----- end";
  expect(redact(line, []).text).toBe("key=[REDACTED PRIVATE KEY] end");
});

test("a PEM BEGIN marker without END drops the rest of the line", () => {
  const result = redact("-----BEGIN PRIVATE KEY----- MIIEvvvv", []);
  expect(result.text).toBe("[REDACTED PRIVATE KEY]");
});

test("a public certificate marker is not treated as a private key", () => {
  const line = "-----BEGIN CERTIFICATE-----";
  expect(redact(line, []).text).toBe(line);
});

test("a line with nothing to redact is returned unchanged", () => {
  const result = redact("GET /health 200", ["supersecret"]);
  expect(result.text).toBe("GET /health 200");
  expect(result.shortSecretsSkipped).toBe(0);
});

test("regex metacharacters in a secret are matched literally", () => {
  const result = redact("v=a.*b+(c)[d]", ["a.*b+(c)[d]"]);
  expect(result.text).toBe("v=[REDACTED]");
});

// The Redactor holds the exact values this agent was given and applies the same rule to every line it returns.
test("a value remembered by the redactor is hidden from every later line, and tokens are hidden without a value", async () => {
  const text = await Effect.runPromise(
    Effect.gen(function* () {
      const redactor = yield* Redactor;
      yield* redactor.remember(["hunter22hunter22"]);
      return [
        yield* redactor.text("pass=hunter22hunter22"),
        yield* redactor.text("key AKIAIOSFODNN7EXAMPLE"),
      ];
    }).pipe(Effect.provide(Redactor.layer)),
  );
  expect(text).toEqual(["pass=[REDACTED]", "key [REDACTED]"]);
});
