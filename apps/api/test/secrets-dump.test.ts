import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKey, open } from "@/crypto/envelope";
import { createPostgresStore } from "@/rpc/pg-store";
import { type Store, secretBinding } from "@/rpc/store";
import { createSecretVersion, versionAad } from "@/secrets/versions";

// Runs only when a test database is configured. Refuses any database whose name does not end in _test.
const url = process.env.SCALIA_DB_URL ?? "";
const hasDb = url !== "";
if (hasDb && !new URL(url).pathname.slice(1).endsWith("_test")) {
  throw new Error(
    "SCALIA_DB_URL must point at a database whose name ends in _test; refusing to run",
  );
}

describe.skipIf(!hasDb)("secrets in the database dump", () => {
  let sql: Bun.SQL;
  let store: Store;

  beforeAll(() => {
    sql = new Bun.SQL(url);
    store = createPostgresStore();
  });

  afterAll(async () => {
    await sql.close();
  });

  // Every text-like column of every table in the public schema, as "table.column" pairs.
  const textColumns = async () => {
    const rows = await sql`select table_name, column_name from information_schema.columns
      where table_schema = 'public' and data_type in ('text', 'character varying', 'json', 'jsonb')`;
    return (rows as Array<{ table_name: string; column_name: string }>).map((row) => ({
      table: row.table_name,
      column: row.column_name,
    }));
  };

  // Returns the "table.column" pairs whose text (or jsonb rendered as text) contains the needle.
  const columnsHolding = async (needle: string) => {
    const hits: string[] = [];
    for (const { table, column } of await textColumns()) {
      const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
      const rows = await sql.unsafe(
        `select count(*)::int as n from ${quoted(table)} where strpos(${quoted(column)}::text, $1) > 0`,
        [needle],
      );
      if (Number(rows[0]?.n) > 0) hits.push(`${table}.${column}`);
    }
    return hits;
  };

  test("a stored secret is sealed: no text or jsonb column in the public schema holds its plaintext", async () => {
    // A distinctive plaintext, so a match anywhere in the dump cannot be coincidence.
    const plaintext = `plain-secret-${crypto.randomUUID()}`;
    const name = `db-password-${crypto.randomUUID().slice(0, 8)}`;
    const scope = { scopeType: "project", scopeId: crypto.randomUUID() } as const;
    const binding = secretBinding(scope, name);
    const dek = generateKey();

    // The same path the app uses: seal with the DEK, then write through the store.
    const version = await createSecretVersion(
      [],
      dek,
      new TextEncoder().encode(plaintext),
      binding,
    );
    await store.secrets.put({ ...scope, name, deleted: false, versions: [version] });

    // The stored row reads back and opens with the DEK, so the ciphertext is the sealed value.
    const stored = await store.secrets.get(scope, name);
    const [storedVersion] = stored?.versions ?? [];
    expect(storedVersion?.sealed).toEqual(version.sealed);
    const opened = await open(dek, version.sealed, versionAad(binding, version.version));
    expect(new TextDecoder().decode(opened)).toBe(plaintext);

    // The sealed ciphertext is not the plaintext and does not contain it.
    expect(version.sealed.ciphertext).not.toBe(plaintext);
    expect(version.sealed.ciphertext).not.toContain(plaintext);

    // Dump check: no text or jsonb column anywhere in the public schema holds the plaintext.
    expect(await columnsHolding(plaintext)).toEqual([]);

    // Positive control: the scan does see the ciphertext, so an empty plaintext result means something.
    expect(await columnsHolding(version.sealed.ciphertext)).toContain("secret_version.ciphertext");
  });
});
