import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Duration, Effect, Fiber } from "effect";
import { identityChanged } from "@/net/identity";

// Bug link-stale-identity: the panel link read identity.json once and reconnected with that certificate forever, so neither a
// renewed certificate nor a re-enrollment (spec vm-reenroll) reached the link until agent-net restarted. The link ends its
// session when the file changes, and its next round reads the new certificate.
test("identityChanged ends once the identity file's contents change, and not before", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scalia-identity-"));
  const path = join(dir, "identity.json");
  writeFileSync(path, '{"certificatePem":"old"}');
  try {
    const ended = await Effect.runPromise(
      Effect.gen(function* () {
        const watch = yield* Effect.forkChild(identityChanged(path, Duration.millis(20)));
        yield* Effect.sleep(Duration.millis(100));
        const before = watch.pollUnsafe() !== undefined;
        yield* Effect.sync(() => writeFileSync(path, '{"certificatePem":"new"}'));
        yield* Fiber.join(watch).pipe(Effect.timeout(Duration.seconds(2)));
        return before;
      }).pipe(Effect.provide(BunServices.layer)),
    );
    expect(ended).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
