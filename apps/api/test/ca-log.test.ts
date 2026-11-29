import { expect, test } from "bun:test";
import { withoutPem } from "@/index";

// Debt row (error-leak review, 2026-11-28): the agent CA's load error was logged raw, and a parser error can quote the key.
test("the agent CA load error is logged without any PEM block it quotes", () => {
  const key = "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMG\n-----END PRIVATE KEY-----";
  expect(withoutPem(`DataError: invalid key ${key} at line 2`)).toBe(
    "DataError: invalid key [PEM block left out] at line 2",
  );
  expect(withoutPem("ENOENT: /etc/scalia/agent-ca.key")).toBe("ENOENT: /etc/scalia/agent-ca.key");
  expect(withoutPem("cut -----BEGIN PRIVATE KEY-----\nMIGH")).toBe("cut [PEM block left out]");
});
