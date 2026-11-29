import { expect, test } from "bun:test";
import { type Effect, ManagedRuntime } from "effect";
import { generateKey } from "@/crypto/envelope";
import { scopeKeysPostgres } from "@/crypto/scope-keys";
import { makePanelDrizzle, PanelDbLive } from "@/db/client";

// T054 (ADR-019): each secret scope has its own data key, wrapped by the panel KEK and stored once. Runs only with a test
// database (SCALIA_DB_URL).
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";

const withKeys = async <A>(use: (db: Effect.Success<typeof makePanelDrizzle>) => Promise<A>) => {
  const runtime = ManagedRuntime.make(PanelDbLive);
  try {
    return await use(await runtime.runPromise(makePanelDrizzle));
  } finally {
    await runtime.dispose();
  }
};
const scope = () => ({ scopeType: "org" as const, scopeId: `org-${crypto.randomUUID()}` });
const bytes = (key: { ok: boolean; key?: Uint8Array }) =>
  key.ok ? Buffer.from(key.key ?? []).toString("hex") : "";

test.skipIf(!hasDb)("a scope gets one data key: the second use returns the same key", async () => {
  await withKeys(async (db) => {
    const keys = scopeKeysPostgres(db, generateKey());
    const org = scope();
    const first = await keys.dataKey(org);
    const second = await keys.dataKey(org);
    expect(first.ok).toBe(true);
    expect(bytes(second)).toBe(bytes(first));
  });
});

test.skipIf(!hasDb)(
  "two scopes get two keys, and two first uses that race agree on one",
  async () => {
    await withKeys(async (db) => {
      const keys = scopeKeysPostgres(db, generateKey());
      const org = scope();
      const [a, b] = await Promise.all([keys.dataKey(org), keys.dataKey(org)]);
      expect(bytes(a)).toBe(bytes(b));
      const other = await keys.dataKey(scope());
      expect(bytes(other)).not.toBe(bytes(a));
    });
  },
);

test.skipIf(!hasDb)(
  "a key wrapped by another KEK is refused with a fix, never returned",
  async () => {
    await withKeys(async (db) => {
      const org = scope();
      await scopeKeysPostgres(db, generateKey()).dataKey(org);
      const refused = await scopeKeysPostgres(db, generateKey()).dataKey(org);
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.fix).toContain("SCALIA_KEK_FILE");
    });
  },
);
