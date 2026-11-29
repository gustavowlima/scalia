import { expect, test } from "bun:test";
import { Option, Schema } from "effect";
import { AgentOperation } from "@/agent-operations";

// Bug (assessed 2026-11-28, sc004 run): a replica's image was never pulled onto the VM, so replica.start was refused ("not in
// the image store of this VM") unless an operator pulled it by hand. image.pull names the image by digest, and nothing else.
const decode = Schema.decodeUnknownOption(AgentOperation);

test("image.pull names an image by digest; a tag is refused", () => {
  const digest = `sha256:${"a".repeat(64)}`;
  expect(
    Option.isSome(
      decode({ op: "image.pull", reference: `127.0.0.1:5000/scalia-test/app@${digest}` }),
    ),
  ).toBe(true);
  expect(
    Option.isSome(decode({ op: "image.pull", reference: "127.0.0.1:5000/scalia-test/app:1" })),
  ).toBe(false);
});
