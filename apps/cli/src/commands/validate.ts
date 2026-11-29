import { Effect } from "effect";
import { PlatError } from "@/client";

// Digest references only: a tag such as :latest can move under the same name, a digest cannot.
const digestReference = /^[A-Za-z0-9][A-Za-z0-9._/:-]*@sha256:[a-f0-9]{64}$/;

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export const refusal = (message: string, cause: unknown, fix: string) =>
  new PlatError({ message, cause, fix });

export const requireDigest = (image: string) =>
  digestReference.test(image)
    ? Effect.succeed(image)
    : Effect.fail(
        refusal(
          "Refusing to deploy: the image is not a sha256 digest reference",
          `Got "${image}". Tags such as :latest can change under the same name.`,
          "Pass the immutable digest, for example registry.example/app@sha256:<64 hex characters>.",
        ),
      );

export const requireIsoTime = (flag: string, value: string) =>
  ISO_TIME.test(value) && !Number.isNaN(Date.parse(value))
    ? Effect.succeed(value)
    : Effect.fail(
        refusal(
          `Refusing to continue: ${flag} is not an ISO 8601 timestamp`,
          `Got "${value}".`,
          `Pass ${flag} as a full timestamp, for example 2026-11-27T10:00:00Z.`,
        ),
      );

// The words of --command, split as a shell splits them (bug cli-command-quoting): single quotes keep everything literal,
// double quotes keep spaces and take \" and \\ as escapes, and outside quotes a backslash escapes the next character. No
// expansion of any kind: the words go to the panel as the replica's argument list.
export const commandWords = (text: string) => {
  const words: string[] = [];
  let word: string | undefined;
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      else word = (word ?? "") + ch;
    } else if (quote === '"') {
      if (ch === '"') quote = undefined;
      else if (ch === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\"))
        word = (word ?? "") + (text[++i] ?? "");
      else word = (word ?? "") + ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      word ??= "";
    } else if (ch === "\\" && i + 1 < text.length) {
      word = (word ?? "") + (text[++i] ?? "");
    } else if (/\s/.test(ch)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? "") + ch;
  }
  if (quote !== undefined)
    return Effect.fail(
      refusal(
        "Refusing the command: a quote is not closed",
        `Got ${JSON.stringify(text)}, with an unclosed ${quote} quote.`,
        "Close the quote, or escape it with a backslash, then run the command again.",
      ),
    );
  if (word !== undefined) words.push(word);
  return Effect.succeed(words);
};
