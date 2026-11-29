import { afterEach, expect, test } from "bun:test";
import { cleanup, screen } from "@testing-library/react";
import { EnvSwitch, pickEnv } from "@/features/projects/env-switch";
import { renderInRouter } from "./router";

afterEach(cleanup);

const env = (name: string) => ({
  id: `env-${name}`,
  projectId: "p1",
  name,
  kind: "standard" as const,
});

test("the environment selector defaults to production when the URL names none @002-web", () => {
  expect(pickEnv([env("staging"), env("production")])).toBe("production");
  expect(pickEnv([env("staging")])).toBe("staging");
  expect(pickEnv([env("staging"), env("production")], "staging")).toBe("staging");
  expect(pickEnv([env("staging")], "gone")).toBe("staging");
});

test("the selector marks the current environment and lists them all @002-web", async () => {
  await renderInRouter(
    <EnvSwitch
      projectSlug="checkout"
      envs={[env("production"), env("staging")]}
      current="production"
    />,
    "/p/checkout",
  );
  const on = screen.getByRole("radio", { name: "production" });
  expect(on.getAttribute("data-state")).toBe("on");
  expect(screen.getByRole("radio", { name: "staging" }).getAttribute("data-state")).toBe("off");
});
