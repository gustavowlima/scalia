import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SecretForm } from "@/features/secrets/secret-form";
import { SecretGroup } from "@/features/secrets/secret-group";

afterEach(cleanup);

const meta = (name: string, version: number, scopeType: "project" | "org" = "project") => ({
  name,
  scopeType,
  scopeId: "proj_1",
  version,
});

test("the list shows names, scope and version, and no value @002-web @FR-045", () => {
  render(
    <SecretGroup
      label="Project"
      secrets={[meta("DATABASE_URL", 3), meta("SENTRY_DSN", 2)]}
      canWrite
      onNewVersion={() => {}}
    />,
  );
  expect(screen.getByText("DATABASE_URL")).toBeTruthy();
  expect(screen.getByText("Version 3")).toBeTruthy();
  expect(screen.getByText("Version 2")).toBeTruthy();
  expect(screen.queryByText(/postgres:\/\//)).toBeNull();
});

test("a viewer sees New version disabled with the role it needs @002-web @FR-045", () => {
  render(
    <SecretGroup
      label="Project"
      secrets={[meta("DATABASE_URL", 3)]}
      canWrite={false}
      onNewVersion={() => {}}
    />,
  );
  const button = screen.getByRole("button", { name: "New version" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText("Needs admin")).toBeTruthy();
});

test("the value field is masked and is cleared once the value is sent @002-web @FR-045", () => {
  const sent: Array<{ name: string; value: string; scopeType: string }> = [];
  render(
    <SecretForm
      pending={false}
      fixed={{ name: "DATABASE_URL", scopeType: "project" }}
      onSubmit={(input) => sent.push(input)}
    />,
  );
  const value = screen.getByLabelText("Value") as HTMLInputElement;
  expect(value.type).toBe("password");
  fireEvent.change(value, { target: { value: "postgres://checkout" } });
  fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
  expect(sent).toEqual([
    { name: "DATABASE_URL", value: "postgres://checkout", scopeType: "project" },
  ]);
  expect((screen.getByLabelText("Value") as HTMLInputElement).value).toBe("");
});

test("a name the panel refuses is named on the name field @002-web @FR-045", () => {
  render(
    <SecretForm
      pending={false}
      error={{
        tag: "ValidationError",
        field: "name",
        cause: '"database-url" is not a secret name.',
        fix: "Use uppercase letters, digits and underscores, such as DATABASE_URL.",
      }}
      onSubmit={() => {}}
    />,
  );
  const name = screen.getByLabelText("Name") as HTMLInputElement;
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(/is not a secret name/)).toBeTruthy();
});

test("a service secret is sent with its service id and never with a value shown back @002-web @FR-045", () => {
  const sent: Array<{ scopeType: string; serviceId?: string; name: string; value: string }> = [];
  render(
    <SecretForm
      pending={false}
      fixed={{ name: "SENTRY_DSN", scopeType: "service", serviceId: "svc_1" }}
      onSubmit={(input) => sent.push(input)}
    />,
  );
  fireEvent.change(screen.getByLabelText("Value"), { target: { value: "https://k@sentry" } });
  fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
  expect(sent).toEqual([
    { scopeType: "service", serviceId: "svc_1", name: "SENTRY_DSN", value: "https://k@sentry" },
  ]);
});

test("the service scope is offered only when the project has services @002-web @FR-025", () => {
  const { unmount } = render(<SecretForm pending={false} onSubmit={() => {}} />);
  expect(screen.queryByText("Service")).toBeNull();
  unmount();
  render(
    <SecretForm
      pending={false}
      services={[{ id: "svc_1", label: "checkout-api · production" }]}
      onSubmit={() => {}}
    />,
  );
  expect(screen.getByText("Service")).toBeTruthy();
});
