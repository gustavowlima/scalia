import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { DeviceApproval } from "@/features/device/device-screen";

afterEach(cleanup);

// @002-web @FR-020: the approval page names the device and the time the CLI asked, for the owner of the code.
test("the approval page shows the device name and the request time @002-web @FR-020", () => {
  render(
    <DeviceApproval
      code="ABCD-1234"
      busy={false}
      onApprove={() => {}}
      onDeny={() => {}}
      request={{
        deviceName: "Work laptop",
        requestedAt: "2026-11-28T03:21:00.000Z",
        organizationAccess: true,
      }}
    />,
  );
  expect(screen.getByText("Work laptop")).toBeTruthy();
  expect(screen.getByText("Requested 2026-11-28 03:21 UTC")).toBeTruthy();
});

test("a request without a name or a time says so, and nothing is invented @002-web @FR-020", () => {
  render(
    <DeviceApproval
      code="ABCD-1234"
      busy={false}
      onApprove={() => {}}
      onDeny={() => {}}
      request={{ deviceName: null, requestedAt: null, organizationAccess: true }}
    />,
  );
  expect(screen.getByText("The CLI sent no device name")).toBeTruthy();
  expect(screen.getByText("Requested time not recorded")).toBeTruthy();
});

test("without the owner's details the page shows only the code and the actions @002-web @FR-020", () => {
  render(<DeviceApproval code="ABCD-1234" busy={false} onApprove={() => {}} onDeny={() => {}} />);
  expect(screen.queryByText("Device")).toBeNull();
  expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
});
