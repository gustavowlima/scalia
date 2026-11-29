import { Schema } from "effect";
import { createOTLPDrain } from "evlog/otlp";

// Platform telemetry (ADR-034): evlog sends OTLP logs straight to VictoriaLogs, with no collector per host.
// The bearer token is read from a file at start and only ever lives inside the drain's headers.

export const SERVICE_NAME = "scalia-api";

const ENVIRONMENTS = ["dev", "staging", "prod"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

// Every refusal carries cause and fix (FR-072), like the errors in rpc/errors.ts.
export class TelemetryConfigError extends Schema.TaggedError<TelemetryConfigError>()(
  "TelemetryConfigError",
  {
    cause: Schema.String,
    fix: Schema.String,
  },
) {}

// Holds no token on purpose: the token is read only by createTelemetryDrain.
export type TelemetryConfig = {
  readonly endpoint: string;
  readonly tokenFile: string;
  readonly environment: Environment;
};

type Env = Record<string, string | undefined>;

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

function refuse(cause: string, fix: string): never {
  throw new TelemetryConfigError({ cause, fix });
}

function parseEndpoint(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    refuse(
      "SCALIA_OTLP_LOGS_ENDPOINT is not a valid URL.",
      "Set it to the OTLP base URL, for example https://victorialogs.internal:9428/insert/opentelemetry.",
    );
  }
  if (url.protocol === "https:") return raw;
  if (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)) return raw;
  refuse(
    `SCALIA_OTLP_LOGS_ENDPOINT uses ${url.protocol} for ${url.hostname}; only https is allowed, and http only for 127.0.0.1 or localhost.`,
    "Use an https:// endpoint. Plain http is accepted only for local tests on 127.0.0.1 or localhost.",
  );
}

function parseEnvironment(raw: string | undefined): Environment {
  const found = ENVIRONMENTS.find((name) => name === raw);
  if (found !== undefined) return found;
  // The value is not echoed: the refusal names the allowed values only.
  refuse(
    `SCALIA_ENVIRONMENT is not set or is not an allowed value; allowed values are ${ENVIRONMENTS.join(", ")}.`,
    `Set SCALIA_ENVIRONMENT to one of: ${ENVIRONMENTS.join(", ")}.`,
  );
}

// Returns null when SCALIA_OTLP_LOGS_ENDPOINT is missing: telemetry is off (development runs without it).
export async function loadTelemetryConfig(env: Env = Bun.env): Promise<TelemetryConfig | null> {
  const rawEndpoint = env.SCALIA_OTLP_LOGS_ENDPOINT?.trim();
  if (rawEndpoint === undefined || rawEndpoint === "") return null;

  const endpoint = parseEndpoint(rawEndpoint);
  const environment = parseEnvironment(env.SCALIA_ENVIRONMENT);

  const tokenFile = env.SCALIA_OTLP_TOKEN_FILE?.trim();
  if (tokenFile === undefined || tokenFile === "") {
    refuse(
      "SCALIA_OTLP_TOKEN_FILE is not set but SCALIA_OTLP_LOGS_ENDPOINT is.",
      "Set SCALIA_OTLP_TOKEN_FILE to the path of a file that holds the bearer token for the OTLP endpoint.",
    );
  }
  if (!(await Bun.file(tokenFile).exists())) {
    refuse(
      `SCALIA_OTLP_TOKEN_FILE points to ${tokenFile}, which does not exist.`,
      "Create that file with the bearer token, or fix the path in SCALIA_OTLP_TOKEN_FILE.",
    );
  }

  return { endpoint, tokenFile, environment };
}

// Resource attributes added to every event exported over OTLP.
export function resourceAttributes(
  version: string,
  environment: Environment,
): Record<string, string> {
  return {
    "service.name": SERVICE_NAME,
    "service.version": version,
    "deployment.environment.name": environment,
  };
}

// Reads the token now (at start) and builds the evlog OTLP drain. Does not send anything by itself.
// evlog appends /v1/logs to the endpoint, so SCALIA_OTLP_LOGS_ENDPOINT is the base URL.
export async function createTelemetryDrain(config: TelemetryConfig, version: string) {
  const token = (await Bun.file(config.tokenFile).text()).trim();
  if (token === "") {
    refuse(
      `The token file ${config.tokenFile} is empty.`,
      "Write the bearer token issued for this environment into that file, then restart the API.",
    );
  }
  return createOTLPDrain({
    endpoint: config.endpoint,
    serviceName: SERVICE_NAME,
    headers: { Authorization: `Bearer ${token}` },
    resourceAttributes: resourceAttributes(version, config.environment),
  });
}
