import { expect, test } from "bun:test";
import { IDENTITY_PATH } from "@/exec/state-disk";
import { loadConfig } from "@/main";
import { AGENT_STATE_DIR } from "@/state-dir";

// agent-net and the disk wipe read the same identity file: the wipe's path is the agent's, under the one state directory.
test("the agent's identity file is the wipe's identity file, in the one state directory", () => {
  const config = loadConfig({}, []);
  expect(config.ok).toBe(true);
  if (config.ok) expect(`${config.value.stateDir}/identity.json`).toBe(IDENTITY_PATH);
  expect(IDENTITY_PATH).toBe(`${AGENT_STATE_DIR}/identity.json`);
});

test("a state directory other than the wipe's is refused, by env and by flag; the fixed one is accepted", () => {
  const byEnv = loadConfig({ SCALIA_STATE_DIR: "/srv/scalia/state" }, []);
  expect(byEnv.ok).toBe(false);
  if (!byEnv.ok) {
    expect(byEnv.error.cause).toMatch(/is not \/var\/lib\/scalia\/state/);
    expect(byEnv.error.fix).toMatch(/not configurable/);
  }
  const byFlag = loadConfig({}, ["--state-dir=/srv/other"]);
  expect(byFlag.ok).toBe(false);
  expect(loadConfig({ SCALIA_STATE_DIR: AGENT_STATE_DIR }, []).ok).toBe(true);
});
