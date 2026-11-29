// TXT lookups for domain ownership proof (T082) and the DNS-01 check (auto.ts). The lookup itself is node:dns, which
// the server side may use; it is wrapped here in an Effect, and the Promise call is awaited only inside Effect.tryPromise.
import { promises as dns } from "node:dns";
import { Effect, Layer } from "effect";
import { DnsUnavailable, TxtResolver, type TxtResolverShape } from "@/domains/custom";

// A name with no TXT record (or no such name) is an empty answer, not an error: the caller compares values.
const ABSENT = new Set(["ENODATA", "ENOTFOUND"]);

export const txtLookup = (name: string): Effect.Effect<ReadonlyArray<string>, DnsUnavailable> =>
  Effect.tryPromise({
    try: () => dns.resolveTxt(name),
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

export const dnsTxtResolver: TxtResolverShape = { txt: txtLookup };

export const DnsTxtResolverLive = Layer.succeed(TxtResolver, dnsTxtResolver);
