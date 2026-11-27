import { PgClient } from "@effect/sql-pg";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import { Config, Effect, Layer } from "effect";

// The panel database URL comes from the environment only (never from code or the repo).
const PanelDbUrl = Config.Redacted("SCALIA_DB_URL");

// Connection layer built from the secret URL, read lazily when the program starts.
export const PanelDbLive = Layer.unwrap(Effect.map(PanelDbUrl, (url) => PgClient.layer({ url })));

// Drizzle over the Effect SQL client; queries run as Effects inside PanelDbLive.
export const makePanelDrizzle = PgDrizzle.makeWithDefaults();
