// One place for the e2e stack: the panel on scalia_test (the tests refuse any other database name), the built web app
// served by the panel, and the fixture file the seed writes. Test values only; no production secret is used here.
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const WEB_ROOT = path.resolve(here, "../../..");
export const API_ROOT = path.resolve(WEB_ROOT, "../api");
export const PORT = 8090;
export const BASE_URL = `http://127.0.0.1:${PORT}`;
export const FIXTURE = "/tmp/scalia-e2e/fixture.json";
// Screenshots of the e2e run are kept with the spec (Playwright clears test-results on every run).
export const SCREENS = path.resolve(WEB_ROOT, "../../specs/002-web/screenshots");

export const STACK_ENV: Record<string, string> = {
  SCALIA_DB_URL: "postgresql://scalia@127.0.0.1:55432/scalia_test",
  BETTER_AUTH_SECRET: "scalia-e2e-test-secret-0123456789abcdef0123",
  BETTER_AUTH_URL: BASE_URL,
  SCALIA_API_PORT: String(PORT),
  SCALIA_WEB_DIST: path.join(WEB_ROOT, "dist"),
  E2E_FIXTURE: FIXTURE,
};

export type Fixture = {
  readonly email: string;
  readonly password: string;
  readonly totpSecret: string;
  readonly orgId: string;
  readonly projectSlug: string;
  readonly serviceId: string;
  readonly vmId: string;
  readonly envName: string;
};
