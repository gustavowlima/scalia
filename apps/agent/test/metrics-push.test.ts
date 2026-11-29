import { expect, test } from "bun:test";
import { Effect } from "effect";
import { collectRound } from "@/net/metrics-push";
import { fakeLink } from "./support/fake-link";

const A = "0b4c2c1e-5f1a-4c3e-9d2b-7a6e5f4d3c2b-0";
const B = "0b4c2c1e-5f1a-4c3e-9d2b-7a6e5f4d3c2b-1";
const stats = {
  cpuSeconds: 2.5,
  memoryBytes: 1024,
  ioReadBytes: 10,
  ioWriteBytes: 20,
  restarts: 1,
};

// T079: one round reads every listed replica; a replica whose counters cannot be read is skipped and named, the rest go.
test("a round samples each readable replica and skips the unreadable one with a warning", async () => {
  const link = fakeLink({
    replicas: [
      { id: A, image: "registry/app@sha256:aa" },
      { id: B, image: "registry/app@sha256:aa" },
    ],
    stats: { [A]: stats },
  });
  const said: string[] = [];
  const samples = await Effect.runPromise(
    collectRound(link.link, 1_700_000_000_000, (text) => Effect.sync(() => void said.push(text))),
  );
  expect(samples).toEqual([{ replicaId: A, at: 1_700_000_000_000, ...stats }]);
  expect(said.some((text) => text.includes(B))).toBe(true);
});

test("a replica list that cannot be read gives an empty round, not a failure", async () => {
  const link = fakeLink({});
  const said: string[] = [];
  const samples = await Effect.runPromise(
    collectRound(link.link, 0, (text) => Effect.sync(() => void said.push(text))),
  );
  expect(samples).toEqual([]);
  expect(said.length).toBe(1);
});
