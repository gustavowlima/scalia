import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { type NewProjectApi, NewProjectFlow } from "@/features/new-project/new-project-flow";
import { renderInRouter } from "./router";

afterEach(cleanup);

const DIGEST = `registry.btb.dev/invoices@sha256:${"a".repeat(64)}`;

// A fake panel: each call is recorded in order so a test can assert the sequence the flow sends.
const fakeApi = (overrides: Partial<NewProjectApi> = {}) => {
  const calls: string[] = [];
  const api: NewProjectApi = {
    createProject: async ({ slug }) => {
      calls.push(`project:${slug}`);
      return { id: "p1", slug };
    },
    createEnvironment: async ({ name }) => {
      calls.push(`env:${name}`);
      return { id: "e1" };
    },
    createService: async ({ name }) => {
      calls.push(`service:${name}`);
      return { id: "s1" };
    },
    deploy: async ({ imageDigest }) => {
      calls.push(`deploy:${imageDigest}`);
      return { id: "op1", phase: "pending" };
    },
    watchOperation: (_id, onPhase) => {
      onPhase("health_wait");
      onPhase("done");
      return () => {};
    },
    ...overrides,
  };
  return { api, calls };
};

const render = (api: NewProjectApi, canCreate = true) =>
  renderInRouter(<NewProjectFlow api={api} orgId="o1" canCreate={canCreate} />, "/projects/new");

const continueFrom = async (image: string) => {
  fireEvent.change(screen.getByLabelText("Image"), { target: { value: image } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
};

test("a Docker image must be pinned by digest before the flow continues @002-web @FR-035", async () => {
  const { api } = fakeApi();
  await render(api);
  fireEvent.change(screen.getByLabelText("Image"), {
    target: { value: "registry.btb.dev/invoices:latest" },
  });
  expect(screen.getByText(/Tags can change under you/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("pending items block Deploy until the health check path is set @002-web @FR-035", async () => {
  const { api } = fakeApi();
  await render(api);
  await continueFrom(DIGEST);
  fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "Invoices" } });
  expect(screen.getByText(/needs a health check path before you can deploy/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Deploy" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Health check path"), { target: { value: "/healthz" } });
  expect((screen.getByRole("button", { name: "Deploy" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

test("Deploy creates the project, the production environment and the service, then deploys the digest @002-web @FR-035", async () => {
  const { api, calls } = fakeApi();
  await render(api);
  await continueFrom(DIGEST);
  fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "Invoices" } });
  fireEvent.change(screen.getByLabelText("Health check path"), { target: { value: "/healthz" } });
  fireEvent.click(screen.getByRole("button", { name: "Deploy" }));
  await waitFor(() => expect(screen.getByText(/invoices is live/)).toBeTruthy());
  expect(calls).toEqual([
    "project:invoices",
    "env:production",
    "service:invoices",
    `deploy:sha256:${"a".repeat(64)}`,
  ]);
});

test("SlugTaken is shown on the slug field, with the fix the panel sent @002-web @FR-035", async () => {
  const { api } = fakeApi({
    createProject: async () => {
      throw {
        _tag: "SlugTaken",
        cause: "That slug is already used in this organization.",
        fix: "Pick another slug.",
      };
    },
  });
  await render(api);
  await continueFrom(DIGEST);
  fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "Invoices" } });
  fireEvent.change(screen.getByLabelText("Health check path"), { target: { value: "/healthz" } });
  fireEvent.click(screen.getByRole("button", { name: "Deploy" }));
  await waitFor(() => expect(screen.getByText(/already used in this organization/)).toBeTruthy());
  expect(screen.getByLabelText("Slug").getAttribute("aria-invalid")).toBe("true");
});

test("a person who cannot create projects sees Deploy disabled, with the role it needs @002-web @FR-040", async () => {
  const { api, calls } = fakeApi();
  await render(api, false);
  await continueFrom(DIGEST);
  fireEvent.change(screen.getByLabelText("Health check path"), { target: { value: "/healthz" } });
  const deploy = screen.getByRole("button", { name: "Deploy" }) as HTMLButtonElement;
  expect(deploy.disabled).toBe(true);
  expect(screen.getByText("Needs admin")).toBeTruthy();
  expect(calls).toEqual([]);
});
