// External registry connections (ADR-035). Pure validation: storage and wiring come later.
// Endpoints follow the SSRF rules of ADR-023 and the host rules of domains/custom.ts.
import { SecretName } from "@scalia/domain";
import { Schema } from "effect";
import type { Result } from "@/domains/custom";
import { validateCustomHost } from "@/domains/custom";

export const REGISTRY_KINDS = [
  "dockerhub",
  "ghcr",
  "ecr",
  "gcr",
  "acr",
  "harbor",
  "custom",
] as const;
export type RegistryKind = (typeof REGISTRY_KINDS)[number];

export type RegistryConnectionInput = {
  readonly kind: string;
  readonly endpoint?: string | undefined;
  readonly credentialSecretName?: string | undefined;
};

export type RegistryConnection = {
  readonly kind: RegistryKind;
  // Origin only, for example https://registry.example.com:5000
  readonly endpoint: string;
  readonly credentialSecretName?: string | undefined;
};

const refuse = (cause: string, fix: string) => ({ ok: false as const, cause, fix });

const isRegistryKind = (value: string): value is RegistryKind =>
  (REGISTRY_KINDS as readonly string[]).includes(value);

// These kinds have one endpoint each, so the connection may omit it.
const FIXED_ENDPOINTS: Partial<Record<RegistryKind, string>> = {
  dockerhub: "https://docker.io",
  ghcr: "https://ghcr.io",
};

// Kinds that may run on a replica address inside the WireGuard mesh (ADR-023).
const REPLICA_KINDS: ReadonlySet<RegistryKind> = new Set<RegistryKind>(["harbor", "custom"]);

// 443 is the https default, so an omitted port in the URL means 443.
const ALLOWED_PORTS: ReadonlySet<string> = new Set(["443", "5000"]);

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const REPLICA_RANGE = "10.96.0.0/12";
const PRIVATE_RANGES = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "127.0.0.0/8",
];

const ipv4ToInt = (ip: string): number =>
  ip.split(".").reduce((acc, octet) => acc * 256 + Number(octet), 0);

const inCidr = (ip: number, cidr: string): boolean => {
  const [base = "", bits = "32"] = cidr.split("/");
  const block = 2 ** (32 - Number(bits));
  return Math.floor(ip / block) === Math.floor(ipv4ToInt(base) / block);
};

const parseEndpoint = (raw: string, kind: RegistryKind): Result<string> => {
  if (!URL.canParse(raw))
    return refuse(
      "endpoint is not a valid URL",
      "Use a full URL, for example https://registry.example.com",
    );
  const url = new URL(raw);
  if (url.protocol !== "https:")
    return refuse(
      `endpoint uses ${url.protocol} and only https is accepted`,
      "Change the endpoint to https://",
    );
  if (url.username !== "" || url.password !== "")
    return refuse(
      "endpoint contains user:pass credentials",
      "Remove the userinfo and reference a credential secret name instead",
    );
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "")
    return refuse(
      "endpoint has a path, query or fragment",
      "Use only the scheme, host and port, for example https://registry.example.com",
    );
  const port = url.port === "" ? "443" : url.port;
  if (!ALLOWED_PORTS.has(port))
    return refuse(`port ${port} is not allowed`, "Use port 443 or 5000");

  const host = url.hostname;
  if (host.startsWith("["))
    return refuse("endpoint is an IPv6 literal", "Use a host name inside the registry's domain");
  if (IPV4.test(host)) {
    const ip = ipv4ToInt(host);
    if (inCidr(ip, REPLICA_RANGE))
      return REPLICA_KINDS.has(kind)
        ? { ok: true, value: url.origin }
        : refuse(
            `IP ${host} is in the replica range 10.96.0.0/12, which only harbor and custom accept`,
            "Use a host name for this kind, or use a harbor or custom connection",
          );
    if (PRIVATE_RANGES.some((cidr) => inCidr(ip, cidr)))
      return refuse(
        `IP ${host} is a private or link-local address`,
        "Use a public host name, or a replica address for harbor or custom",
      );
    return refuse(`IP ${host} is a public IP literal`, "Use a host name instead of an IP address");
  }

  const checked = validateCustomHost(host);
  if (!checked.ok) return checked;
  if (checked.value.endsWith(".localhost"))
    return refuse("endpoint is a localhost name", "Use the registry's public host name");
  return { ok: true, value: url.origin };
};

const resolveEndpoint = (kind: RegistryKind, raw: string | undefined): Result<string> => {
  const fixed = FIXED_ENDPOINTS[kind];
  if (raw === undefined) {
    return fixed !== undefined
      ? { ok: true, value: fixed }
      : refuse(
          `kind ${kind} needs an endpoint`,
          "Set the registry URL, for example https://registry.example.com",
        );
  }
  const parsed = parseEndpoint(raw, kind);
  if (!parsed.ok) return parsed;
  if (fixed !== undefined && parsed.value !== fixed)
    return refuse(
      `endpoint ${parsed.value} is not the fixed endpoint of kind ${kind}`,
      `Use ${fixed}, or omit the endpoint`,
    );
  return parsed;
};

// Tokens are never stored in the connection (ADR-019): only a secret name is accepted.
const TOKEN_PREFIXES = ["ghp_", "AKIA", "Bearer"];
const MAX_SECRET_NAME_LENGTH = 40;

const checkCredential = (name: string | undefined): Result<undefined> => {
  if (name === undefined) return { ok: true, value: undefined };
  // The value is never echoed in the cause, so a leaked token does not reach the logs.
  if (name.length > MAX_SECRET_NAME_LENGTH || TOKEN_PREFIXES.some((p) => name.startsWith(p)))
    return refuse(
      "credentialSecretName looks like a raw token or password",
      "Store the value as a secret and pass only its name, for example REGISTRY_TOKEN",
    );
  if (!Schema.is(SecretName)(name))
    return refuse(
      "credentialSecretName is not a secret name",
      "Use uppercase letters, digits and underscores only, for example REGISTRY_PASSWORD",
    );
  return { ok: true, value: undefined };
};

export const validateRegistryConnection = (
  input: RegistryConnectionInput,
): Result<RegistryConnection> => {
  if (!isRegistryKind(input.kind))
    return refuse(
      `kind "${input.kind}" is not a registry kind`,
      `Use one of: ${REGISTRY_KINDS.join(", ")}`,
    );
  const endpoint = resolveEndpoint(input.kind, input.endpoint);
  if (!endpoint.ok) return endpoint;
  const credential = checkCredential(input.credentialSecretName);
  if (!credential.ok) return credential;
  return {
    ok: true,
    value: {
      kind: input.kind,
      endpoint: endpoint.value,
      credentialSecretName: input.credentialSecretName,
    },
  };
};

// Digest pin only: repository@sha256:<64 hex>. Tags are refused, as in apps/agent/src/exec/quadlet.ts.
const DIGEST_REF = /^([^@\s]+)@sha256:([a-f0-9]{64})$/;
const REPO_SEGMENT = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const DOCKER_HUB_HOST = "docker.io";

export type PinnedImage = { readonly repository: string; readonly digest: string };

export const imageRefAllowed = (
  reference: string,
  connection: RegistryConnection,
): Result<PinnedImage> => {
  const match = DIGEST_REF.exec(reference);
  if (!match)
    return refuse(
      "image reference is not pinned by digest",
      "Pin the image as repository@sha256:<64 hex>; tags are refused",
    );
  const parts = (match[1] ?? "").split("/");
  const first = parts[0] ?? "";
  // Same rule as Docker: a first segment with a dot, a colon or "localhost" is the registry host.
  const hasHost =
    parts.length > 1 && (first.includes(".") || first.includes(":") || first === "localhost");
  const host = hasHost ? first.toLowerCase() : DOCKER_HUB_HOST;
  const repoParts = hasHost ? parts.slice(1) : parts;
  const last = repoParts.at(-1) ?? "";
  if (last.includes(":"))
    return refuse("image reference carries a tag", "Remove the tag and keep only the digest pin");
  if (repoParts.length === 0 || !repoParts.every((segment) => REPO_SEGMENT.test(segment)))
    return refuse(
      "image repository name is not valid",
      "Use lowercase letters, digits, '.', '_' or '-' in each path segment",
    );
  const expectedHost = new URL(connection.endpoint).host;
  if (host !== expectedHost)
    return refuse(
      `image registry ${host} does not match connection registry ${expectedHost}`,
      `Use an image from ${expectedHost}, or create a connection for ${host}`,
    );
  return { ok: true, value: { repository: repoParts.join("/"), digest: match[2] ?? "" } };
};
