import { expect, test } from "bun:test";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { cloudflareDnsProvider } from "../../apps/api/src/domains/cloudflare-dns";

// T043 against the real Cloudflare API: a TXT record is created under the given zone, read back from public DNS
// (Cloudflare's resolver over DNS-over-HTTPS), and removed. The token is read from a file and never printed.
//
// Run: SCALIA_CLOUDFLARE_TOKEN_FILE=<file with the API token (Zone: DNS: Edit)> SCALIA_CLOUDFLARE_ZONE=<zone, e.g. example.com> \
//   bun test tests/integration/cloudflare-dns.test.ts
const tokenFile = process.env.SCALIA_CLOUDFLARE_TOKEN_FILE ?? "";
const zone = process.env.SCALIA_CLOUDFLARE_ZONE ?? "";
const enabled = tokenFile !== "" && zone !== "";

// The TXT values public DNS returns for a name, without their quotes.
const publicTxt = async (name: string): Promise<ReadonlyArray<string>> => {
  const response = await fetch(
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`,
    { headers: { accept: "application/dns-json" } },
  );
  const body = (await response.json()) as { Answer?: ReadonlyArray<{ data: string }> };
  return (body.Answer ?? []).map((answer) => answer.data.replaceAll('"', ""));
};

test.skipIf(!enabled)(
  "a TXT record is created on Cloudflare, visible in public DNS, then removed",
  async () => {
    const token = (await Bun.file(tokenFile).text()).trim();
    const name = `_acme-challenge.scalia-test-${crypto.randomUUID().slice(0, 8)}.${zone}`;
    const value = `scalia-${crypto.randomUUID()}`;
    const run = <A, E>(
      use: (dns: Effect.Success<ReturnType<typeof cloudflareDnsProvider>>) => Effect.Effect<A, E>,
    ) =>
      Effect.runPromise(
        cloudflareDnsProvider({ token }).pipe(
          Effect.flatMap(use),
          Effect.provide(FetchHttpClient.layer),
        ),
      );
    await run((dns) => dns.setTxt(name, value));
    try {
      let visible = false;
      for (let tries = 0; tries < 30 && !visible; tries += 1) {
        visible = (await publicTxt(name)).includes(value);
        if (!visible) await Bun.sleep(2_000);
      }
      expect(visible).toBe(true);
    } finally {
      await run((dns) => dns.removeTxt(name, value));
    }
  },
  120_000,
);
