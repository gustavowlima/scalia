import { expect, test } from "bun:test";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { cloudflareDnsProvider } from "../../apps/api/src/domains/cloudflare-dns";
import { authoritativeTxtResolver } from "../../apps/api/src/domains/txt-dns";

// T043 against the real Cloudflare API: a TXT record is created under the given zone, read back the way the panel's DNS-01
// check reads it (the zone's own nameservers, from the first look right after the record is made; bug dns01-negative-cache),
// and removed. The token is read from a file and never printed.
//
// Run: SCALIA_CLOUDFLARE_TOKEN_FILE=<file with the API token (Zone: DNS: Edit)> SCALIA_CLOUDFLARE_ZONE=<zone, e.g. example.com> \
//   bun test tests/integration/cloudflare-dns.test.ts
const tokenFile = process.env.SCALIA_CLOUDFLARE_TOKEN_FILE ?? "";
const zone = process.env.SCALIA_CLOUDFLARE_ZONE ?? "";
const enabled = tokenFile !== "" && zone !== "";

test.skipIf(!enabled)(
  "a TXT record is created on Cloudflare, visible at the zone's nameservers at once, then removed",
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
        visible = (await Effect.runPromise(authoritativeTxtResolver.txt(name))).includes(value);
        if (!visible) await Bun.sleep(2_000);
      }
      expect(visible).toBe(true);
    } finally {
      await run((dns) => dns.removeTxt(name, value));
    }
  },
  120_000,
);
