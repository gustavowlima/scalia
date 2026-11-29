import { expect, test } from "bun:test";
import { Effect } from "effect";
import { commandWords } from "@/commands/validate";

// Bug cli-command-quoting: --command was split on whitespace, so an argument with a space could not be passed.
const words = (text: string) => Effect.runPromise(commandWords(text));

test("--command splits like a shell: quotes group words, a backslash escapes, an unclosed quote is refused", async () => {
  expect(await words("httpd -f -p 8080 -h /www")).toEqual([
    "httpd",
    "-f",
    "-p",
    "8080",
    "-h",
    "/www",
  ]);
  expect(await words(`sh -c 'while true; do echo "ok"; done'`)).toEqual([
    "sh",
    "-c",
    'while true; do echo "ok"; done',
  ]);
  expect(await words(`echo "a \\"b\\" c" d\\ e`)).toEqual(["echo", 'a "b" c', "d e"]);
  expect(await words(`  spaced   out  `)).toEqual(["spaced", "out"]);
  const refused = await Effect.runPromise(Effect.flip(commandWords(`sh -c 'never closed`)));
  expect(refused.message).toContain("quote");
});
