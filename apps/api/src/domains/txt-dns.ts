// TXT lookups for domain ownership proof (T082) and the DNS-01 check (auto.ts). The lookup itself is node:dns, which
// the server side may use; it is wrapped here in an Effect, and the Promise call is awaited only inside Effect.tryPromise.
import { promises as dns } from "node:dns";
import { Effect, Layer } from "effect";
import { DnsUnavailable, TxtResolver, type TxtResolverShape } from "@/domains/custom";

// A name with no TXT record (or no such name) is an empty answer, not an error: the caller compares values.
const ABSENT = new Set(["ENODATA", "ENOTFOUND"]);

export const txtLookup = (
  name: string,
  resolveTxt: (name: string) => Promise<string[][]> = (target) => dns.resolveTxt(target),
): Effect.Effect<ReadonlyArray<string>, DnsUnavailable> =>
  Effect.tryPromise({
    try: () => resolveTxt(name),
    catch: (error) => error,
  }).pipe(
    Effect.map((records) => records.map((chunks) => chunks.join(""))),
    Effect.catch((error) => {
      const code =
        typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (typeof code === "string" && ABSENT.has(code)) return Effect.succeed([]);
      // The lookup error is logged on the server; the caller gets the fixed cause below.
      return Effect.logError(`the DNS lookup of ${name} failed`, error).pipe(
        Effect.andThen(
          Effect.fail(
            new DnsUnavailable({
              cause: `the DNS lookup of ${name} failed`,
              fix: "Check the resolver the panel uses and retry the verification",
            }),
          ),
        ),
      );
    }),
  );

export const dnsTxtResolver: TxtResolverShape = { txt: (name) => txtLookup(name) };

// The IPv4 addresses of the nameservers of the zone that holds `name`: its parents are asked for NS records, nearest first
// (name itself is not: right after a record is made, a recursive resolver may still answer it from a negative cache).
const authoritativeServers = (name: string): Effect.Effect<ReadonlyArray<string>> =>
  Effect.promise(async () => {
    const labels = name.split(".");
    for (let index = 1; index < labels.length - 1; index += 1) {
      const nameservers = await dns.resolveNs(labels.slice(index).join(".")).catch(() => []);
      if (nameservers.length === 0) continue;
      const addresses = await Promise.all(
        nameservers.map((host) => dns.resolve4(host).catch(() => [])),
      );
      return addresses.flat();
    }
    return [];
  });

// The DNS-01 propagation check (bug dns01-negative-cache): the TXT record is read from the zone's own nameservers, which
// answer a record as soon as the provider publishes it. Through a recursive resolver, the first look right after the record
// was made can cache "no such name" for the zone's negative TTL (minutes), and every later look in the round fails. A zone
// whose nameservers cannot be found falls back to the system resolver (a private test zone, for one).
export const authoritativeTxtResolver: TxtResolverShape = {
  txt: (name) =>
    authoritativeServers(name).pipe(
      Effect.flatMap((servers) => {
        if (servers.length === 0) return txtLookup(name);
        const resolver = new dns.Resolver();
        resolver.setServers([...servers]);
        return txtLookup(name, (target) => resolver.resolveTxt(target));
      }),
    ),
};

export const DnsTxtResolverLive = Layer.succeed(TxtResolver, dnsTxtResolver);
