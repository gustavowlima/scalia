import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StorageRows, StorageTestPanel } from "@/features/settings/backup-destination";
import { StorageConnectForm } from "@/features/settings/storage-connect-form";

afterEach(cleanup);

const bucket = (name: string, status = "ready") => ({
  id: `sto_${name}`,
  orgId: "org_1",
  name,
  endpoint: "https://s3.sa-east-1.amazonaws.com",
  bucket: name,
  status,
});

test("a failed test names the operation that failed, with its detail @002-web @FR-026", () => {
  render(
    <StorageTestPanel
      name="backups-staging"
      result={{
        storageId: "sto_staging",
        passed: false,
        detail: "List objects · AccessDenied: the key lacks s3:ListBucket",
      }}
    />,
  );
  expect(screen.getByText("Test failed")).toBeTruthy();
  expect(screen.getByText(/List objects · AccessDenied: the key lacks s3:ListBucket/)).toBeTruthy();
});

test("a test the panel could not run shows its cause and fix, not a blank result @002-web @FR-026", () => {
  render(
    <StorageTestPanel
      name="backups-staging"
      error={{
        tag: "StorageTestFailed",
        cause: "The write of the test object was refused.",
        fix: "Check the endpoint, the bucket name and the key's write permission, then test again.",
      }}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain(
    "The write of the test object was refused.",
  );
  expect(screen.getByRole("alert").textContent).toContain("then test again.");
});

test("turning Object Lock off shows the warning that backups can be deleted @002-web @FR-026", () => {
  render(<StorageConnectForm pending={false} onSubmit={() => {}} />);
  expect(screen.queryByText(/Object Lock is off/)).toBeNull();
  fireEvent.click(screen.getByRole("switch", { name: "Object Lock" }));
  expect(
    screen.getByText(
      "Object Lock is off: anyone holding this key can delete your backups. Turn on Object Lock on the bucket to protect them.",
    ),
  ).toBeTruthy();
});

test("removing a bucket that databases still use names them and the fix @002-web @FR-026", () => {
  render(
    <StorageRows
      connections={[bucket("backups-prod")]}
      canWrite
      onTest={() => {}}
      onRemove={() => {}}
      error={{
        tag: "InUse",
        cause: "backups-prod is used by 3 databases.",
        fix: "Move those databases to another bucket first.",
      }}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("used by 3 databases");
  expect(screen.getByRole("alert").textContent).toContain(
    "Move those databases to another bucket first.",
  );
});

test("a viewer sees Add bucket and Remove disabled with the role they need @002-web @FR-026 @FR-046", () => {
  render(
    <StorageRows
      connections={[bucket("backups-prod")]}
      canWrite={false}
      onTest={() => {}}
      onRemove={() => {}}
    />,
  );
  const remove = screen.getByRole("button", { name: "Remove" }) as HTMLButtonElement;
  expect(remove.disabled).toBe(true);
  expect(screen.getAllByText("Needs admin").length).toBeGreaterThan(0);
});

test("a bucket without Object Lock warns that backups can be deleted @002-web @FR-026", () => {
  render(
    <StorageRows
      connections={[{ ...bucket("backups-prod"), objectLock: false }]}
      canWrite
      onTest={() => {}}
      onRemove={() => {}}
    />,
  );
  expect(screen.getByText(/Object Lock is off on backups-prod/)).toBeTruthy();
});

test("each bucket shows its last test time, or that it was never tested @002-web @FR-026", () => {
  render(
    <StorageRows
      connections={[
        { ...bucket("backups-prod"), lastTested: "2026-11-27T10:30:00.000Z" },
        { ...bucket("backups-staging"), lastTested: null },
      ]}
      canWrite
      onTest={() => {}}
      onRemove={() => {}}
    />,
  );
  expect(screen.getByText(/Last tested 2026-11-27 10:30 UTC/)).toBeTruthy();
  expect(screen.getByText(/Never tested/)).toBeTruthy();
});

test("a bucket that databases use lists them as dependents @002-web @FR-026", () => {
  render(
    <StorageRows
      connections={[{ ...bucket("backups-prod"), dependents: ["orders-db", "users-db"] }]}
      canWrite
      onTest={() => {}}
      onRemove={() => {}}
    />,
  );
  expect(screen.getByText(/is used by orders-db, users-db/)).toBeTruthy();
});

// Bug storage-refusal-hidden: a refusal that names a field the form does not have (the panel answers field "storage" for
// a bad prefix) was shown nowhere, and Connect bucket looked like it did nothing.
test("a refusal on a field the form does not have is shown above the button @002-web @FR-026", () => {
  render(
    <StorageConnectForm
      pending={false}
      error={{
        tag: "ValidationError",
        field: "storage",
        cause: 'prefix "" is not org/project/env/resource',
        fix: "Use four lowercase segments, for example acme/shop/prod/db",
      }}
      onSubmit={() => {}}
    />,
  );
  expect(screen.getByText(/prefix "" is not org\/project\/env\/resource/)).toBeTruthy();
});

test("the bucket path is required and tells the four segments the panel asks for @002-web @FR-026", () => {
  render(<StorageConnectForm pending={false} onSubmit={() => {}} />);
  for (const [label, value] of [
    ["Name", "backups-prod"],
    ["Endpoint", "https://s3.sa-east-1.amazonaws.com"],
    ["Bucket", "backups-prod"],
    ["Region", "sa-east-1"],
    ["Credential secret", "STORAGE_KEY"],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const submit = screen.getByRole("button", { name: /connect|save/i }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Path in the bucket"), {
    target: { value: "acme/shop/prod/db" },
  });
  expect(submit.disabled).toBe(false);
  expect(screen.getByText(/organization\/project\/environment\/resource/)).toBeTruthy();
});
