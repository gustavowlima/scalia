import { expect, test } from "bun:test";
import { message } from "@/reconcile/types";

// A failure that is not an Error keeps its cause in the log line, instead of "[object Object]".
test("message names the cause of an Error, a typed failure and a plain value", () => {
  expect(message(new Error("refused"))).toBe("refused");
  expect(message({ _tag: "Refused", message: "no such replica" })).toBe("no such replica");
  expect(message({ _tag: "Refused", cause: "no such replica" })).toBe(
    '{"_tag":"Refused","cause":"no such replica"}',
  );
  expect(message("plain")).toBe("plain");
});
