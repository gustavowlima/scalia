import { Conflict, ValidationError } from "@scalia/contracts";
import type { DomainStatus } from "@scalia/domain";
import { validateCustomHost } from "@/domains/custom";

// ACME HTTP-01 planning (T083, ADR-025). Pure: it returns the desired-state entries the panel publishes.
// The panel publishes the token to every healthy edge, and edges never request a certificate themselves.
// The plan has no ACME client call; the panel's issuer runs later and reads the challenge result back.

export type DomainStatusName = keyof typeof DomainStatus;

export type Edge = { readonly id: string; readonly healthy: boolean };

export type Http01Input = {
  readonly host: string;
  readonly token: string;
  // SHA-256 thumbprint of the ACME account key (RFC 7638), base64url. It completes the key authorization.
  readonly accountThumbprint: string;
  readonly status: DomainStatusName;
  readonly edges: ReadonlyArray<Edge>;
};

export type ChallengeEntry = {
  readonly kind: "acme-http-01";
  readonly edgeId: string;
  readonly host: string;
  readonly path: string;
  readonly token: string;
  readonly keyAuthorization: string;
};

// A base64url SHA-256 digest or ACME token: 32 bytes encode to 43 characters with no padding.
const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;

export const planHttp01Challenge = (input: Http01Input): ReadonlyArray<ChallengeEntry> => {
  const host = validateCustomHost(input.host);
  if (!host.ok) throw new ValidationError({ field: "host", cause: host.cause, fix: host.fix });

  if (input.status !== "verified")
    throw new Conflict({
      cause: `domain "${host.value}" has status "${input.status}", the challenge needs "verified"`,
      fix: "Verify the TXT record with domain.verify before issuing a certificate",
    });

  if (!BASE64URL_43.test(input.token))
    throw new ValidationError({
      field: "token",
      cause: `token is ${input.token.length} characters or contains characters outside base64url`,
      fix: "Send the 43-character base64url token that the ACME server issued for this order",
    });

  if (!BASE64URL_43.test(input.accountThumbprint))
    throw new ValidationError({
      field: "accountThumbprint",
      cause: "account thumbprint is not a 43-character base64url SHA-256 digest",
      fix: "Send the RFC 7638 thumbprint of the ACME account key",
    });

  if (input.edges.length === 0)
    throw new ValidationError({
      field: "edges",
      cause: "the edge list is empty, so there is nowhere to publish the challenge",
      fix: "Register at least one edge before issuing a certificate",
    });

  const ids = new Set(input.edges.map((edge) => edge.id));
  if (ids.size !== input.edges.length)
    throw new ValidationError({
      field: "edges",
      cause: "the edge list names the same edge more than once",
      fix: "Send each edge once, by its id",
    });

  const healthy = input.edges.filter((edge) => edge.healthy);
  if (healthy.length === 0)
    throw new Conflict({
      cause: "no edge is healthy, so the challenge would reach no edge",
      fix: "Wait for an edge to report healthy, then plan the challenge again",
    });

  const path = `/.well-known/acme-challenge/${input.token}`;
  const keyAuthorization = `${input.token}.${input.accountThumbprint}`;
  return healthy.map((edge) => ({
    kind: "acme-http-01",
    edgeId: edge.id,
    host: host.value,
    path,
    token: input.token,
    keyAuthorization,
  }));
};
