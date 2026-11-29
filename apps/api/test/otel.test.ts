import { afterEach, describe, expect, test } from "bun:test";
import { loadTelemetryConfig, TelemetryConfigError } from "@/otel";

const TOKEN = "tok_test_SECRET_9f2c";
const tokenPath = `${Bun.env.TMPDIR ?? "/tmp"}/scalia-otel-${crypto.randomUUID()}.token`;

afterEach(async () => {
  await Bun.file(tokenPath)
    .delete()
    .catch(() => undefined);
});

async function writeToken(): Promise<void> {
  await Bun.write(tokenPath, `${TOKEN}\n`);
}

async function refusalOf(load: Promise<unknown>): Promise<TelemetryConfigError> {
  try {
    await load;
  } catch (error) {
    if (error instanceof TelemetryConfigError) return error;
    throw error;
  }
  throw new Error("expected loadTelemetryConfig to refuse");
}

describe("loadTelemetryConfig", () => {
  test("returns null without an endpoint, so telemetry is off", async () => {
    expect(await loadTelemetryConfig({ SCALIA_ENVIRONMENT: "dev" })).toBeNull();
  });

  test("refuses a plain http endpoint for a remote host, with cause and fix", async () => {
    await writeToken();
    const error = await refusalOf(
      loadTelemetryConfig({
        SCALIA_OTLP_LOGS_ENDPOINT: "http://logs.example.com:9428/insert/opentelemetry",
        SCALIA_OTLP_TOKEN_FILE: tokenPath,
        SCALIA_ENVIRONMENT: "prod",
      }),
    );
    expect(error.cause).toContain("only https is allowed");
    expect(error.fix).toContain("https://");
  });

  test("accepts an https endpoint", async () => {
    await writeToken();
    const config = await loadTelemetryConfig({
      SCALIA_OTLP_LOGS_ENDPOINT: "https://logs.example.com/insert/opentelemetry",
      SCALIA_OTLP_TOKEN_FILE: tokenPath,
      SCALIA_ENVIRONMENT: "staging",
    });
    expect(config).toEqual({
      endpoint: "https://logs.example.com/insert/opentelemetry",
      tokenFile: tokenPath,
      environment: "staging",
    });
  });

  test("accepts http only for localhost and 127.0.0.1", async () => {
    await writeToken();
    for (const endpoint of ["http://127.0.0.1:9428", "http://localhost:9428"]) {
      const config = await loadTelemetryConfig({
        SCALIA_OTLP_LOGS_ENDPOINT: endpoint,
        SCALIA_OTLP_TOKEN_FILE: tokenPath,
        SCALIA_ENVIRONMENT: "dev",
      });
      expect(config?.endpoint).toBe(endpoint);
    }
  });

  test("refuses a token file that does not exist, with cause and fix", async () => {
    const error = await refusalOf(
      loadTelemetryConfig({
        SCALIA_OTLP_LOGS_ENDPOINT: "https://logs.example.com",
        SCALIA_OTLP_TOKEN_FILE: tokenPath,
        SCALIA_ENVIRONMENT: "prod",
      }),
    );
    expect(error.cause).toContain("does not exist");
    expect(error.fix).toContain("SCALIA_OTLP_TOKEN_FILE");
  });

  test("the token never appears in the configuration's string form", async () => {
    await writeToken();
    const config = await loadTelemetryConfig({
      SCALIA_OTLP_LOGS_ENDPOINT: "https://logs.example.com",
      SCALIA_OTLP_TOKEN_FILE: tokenPath,
      SCALIA_ENVIRONMENT: "prod",
    });
    expect(JSON.stringify(config)).not.toContain(TOKEN);
    expect(String(config)).not.toContain(TOKEN);
  });

  test("refuses an unknown SCALIA_ENVIRONMENT, with cause and fix", async () => {
    await writeToken();
    const error = await refusalOf(
      loadTelemetryConfig({
        SCALIA_OTLP_LOGS_ENDPOINT: "https://logs.example.com",
        SCALIA_OTLP_TOKEN_FILE: tokenPath,
        SCALIA_ENVIRONMENT: "production",
      }),
    );
    // The refusal names the allowed values and does not echo the rejected value (it could be a secret typed by mistake).
    expect(error.cause).not.toContain("production");
    expect(error.cause).toContain("dev, staging, prod");
    expect(error.fix).toContain("dev, staging, prod");
  });
});
