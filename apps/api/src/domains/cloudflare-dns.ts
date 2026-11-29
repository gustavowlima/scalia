// The Cloudflare adapter of the DNS provider port (T043, ADR-025; decision 2026-11-29: Cloudflare). It writes and removes the
// DNS-01 TXT records of the platform's wildcard certificate through the Cloudflare API v4 with an API token that needs only
// "Zone: DNS: Edit" on the base domain's zone. The token stays in this adapter: it is never logged, and no refusal names it.
//
// The zone is found from the record name: its suffixes are asked for, longest first (_acme-challenge.apps.example.com →
// apps.example.com, then example.com), so no zone id is configured. Cloudflare stores TXT content quoted; values are compared
// without the quotes.
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { DnsProviderFailed, type DnsProviderShape } from "@/domains/auto";

const DEFAULT_API = "https://api.cloudflare.com/client/v4";
// The shortest TTL Cloudflare accepts outside Enterprise zones: the challenge record is short-lived.
const CHALLENGE_TTL = 60;

const envelope = <A extends Schema.Top>(result: A) =>
  Schema.Struct({
    success: Schema.Boolean,
    errors: Schema.Array(Schema.Struct({ message: Schema.String })),
    result: Schema.NullOr(result),
  });
const Zones = envelope(Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })));
const Records = envelope(
  Schema.Array(Schema.Struct({ id: Schema.String, content: Schema.String })),
);
const Written = envelope(Schema.Unknown);

const unquoted = (content: string): string => content.replace(/^"(.*)"$/, "$1");

// The suffixes of a name with at least two labels, longest first.
const zoneCandidates = (name: string): ReadonlyArray<string> => {
  const labels = name.split(".");
  return labels.slice(0, -1).map((_, index) => labels.slice(index).join("."));
};

export const cloudflareDnsProvider = (options: {
  readonly token: string;
  // The API base; tests point it at a fake. Absent: Cloudflare's.
  readonly api?: string;
}): Effect.Effect<DnsProviderShape, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const api = (options.api ?? DEFAULT_API).replace(/\/+$/, "");
    const failed = (what: string, cause: string) =>
      new DnsProviderFailed({
        cause: `Cloudflare ${what} failed: ${cause}`,
        fix: "Check the Cloudflare API token (Zone: DNS: Edit on the base domain's zone) and the zone, then try again",
      });

    // One call: the token as a bearer, the envelope decoded, and a refusal named by Cloudflare's own messages.
    const call = <S extends Schema.Top>(
      what: string,
      request: HttpClientRequest.HttpClientRequest,
      schema: S,
    ) =>
      client.execute(HttpClientRequest.bearerToken(request, options.token)).pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(schema)),
        Effect.mapError((error) => failed(what, String(error))),
        Effect.flatMap((decoded) => {
          // Invariant: every schema passed here is an envelope (success, errors, result).
          const body = decoded as { success: boolean; errors: ReadonlyArray<{ message: string }> };
          return body.success
            ? Effect.succeed(decoded)
            : Effect.fail(
                failed(what, body.errors.map((e) => e.message).join("; ") || "no message"),
              );
        }),
      );

    const zoneOf = Effect.fnUntraced(function* (name: string) {
      for (const candidate of zoneCandidates(name)) {
        const zones = yield* call(
          `zone lookup of ${candidate}`,
          HttpClientRequest.get(`${api}/zones`).pipe(
            HttpClientRequest.setUrlParams({ name: candidate }),
          ),
          Zones,
        );
        const zone = zones.result?.[0];
        if (zone !== undefined) return zone.id;
      }
      return yield* Effect.fail(
        new DnsProviderFailed({
          cause: `no Cloudflare zone the token can see holds ${name}`,
          fix: "Give the token Zone: DNS: Edit on the zone of the base domain, or add that zone to Cloudflare",
        }),
      );
    });

    const txtRecords = (zoneId: string, name: string) =>
      call(
        `listing the TXT records of ${name}`,
        HttpClientRequest.get(`${api}/zones/${zoneId}/dns_records`).pipe(
          HttpClientRequest.setUrlParams({ type: "TXT", name }),
        ),
        Records,
      ).pipe(Effect.map((listed) => listed.result ?? []));

    return {
      setTxt: (name, value) =>
        Effect.gen(function* () {
          const zoneId = yield* zoneOf(name);
          const existing = yield* txtRecords(zoneId, name);
          if (existing.some((record) => unquoted(record.content) === value)) return;
          yield* call(
            `creating the TXT record ${name}`,
            HttpClientRequest.post(`${api}/zones/${zoneId}/dns_records`).pipe(
              HttpClientRequest.bodyJsonUnsafe({
                type: "TXT",
                name,
                content: `"${value}"`,
                ttl: CHALLENGE_TTL,
              }),
            ),
            Written,
          );
        }),
      removeTxt: (name, value) =>
        Effect.gen(function* () {
          const zoneId = yield* zoneOf(name);
          const matching = (yield* txtRecords(zoneId, name)).filter(
            (record) => unquoted(record.content) === value,
          );
          yield* Effect.forEach(
            matching,
            (record) =>
              call(
                `removing the TXT record ${name}`,
                HttpClientRequest.delete(`${api}/zones/${zoneId}/dns_records/${record.id}`),
                Written,
              ),
            { discard: true },
          );
        }),
    };
  });
