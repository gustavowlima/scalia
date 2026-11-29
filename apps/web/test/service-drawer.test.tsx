import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { draftOf, updateFor } from "@/features/services/drawer/draft";
import { networkingPending } from "@/features/services/drawer/pending";
import { NetworkingTab, ScaleTab } from "@/features/services/drawer/tabs";
import { customClassErrors, portError, replicasError } from "@/features/services/validate";
import { renderInRouter } from "./router";

afterEach(cleanup);

const draft = {
  port: "8080",
  exposed: true,
  replicas: "2",
  healthPath: "/healthz",
  timeoutSeconds: "60",
};

test("a port outside 1 to 65535 is named on the port field @002-web @FR-022", async () => {
  await renderInRouter(
    <NetworkingTab
      draft={{ ...draft, port: "70000" }}
      onChange={() => {}}
      domains={[]}
      projectSlug="checkout"
      envName="production"
      serviceName="checkout-api"
    />,
  );
  const field = screen.getByLabelText("Port");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText("Use a port from 1 to 65535.")).toBeTruthy();
});

test("the port rule accepts 1 and 65535 and refuses 0 and 65536 @002-web @FR-022", () => {
  expect(portError("1")).toBeUndefined();
  expect(portError("65535")).toBeUndefined();
  expect(portError("0")).toBeDefined();
  expect(portError("65536")).toBeDefined();
  expect(portError("80.5")).toBeDefined();
});

test("zero replicas is named on the replicas field @002-web @FR-022", () => {
  render(<ScaleTab draft={{ ...draft, replicas: "0" }} onChange={() => {}} />);
  expect(screen.getByLabelText("Replicas").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText("Run at least 1 replica.")).toBeTruthy();
  expect(replicasError("1")).toBeUndefined();
});

test("a custom class outside its limits is named on its field @002-web @FR-022", () => {
  expect(customClassErrors({ cpuMillicores: 50, memoryMb: 512 }).cpu).toBeDefined();
  expect(customClassErrors({ cpuMillicores: 4001, memoryMb: 512 }).cpu).toBeDefined();
  expect(customClassErrors({ cpuMillicores: 100, memoryMb: 127 }).memory).toBeDefined();
  expect(customClassErrors({ cpuMillicores: 4000, memoryMb: 8192 })).toEqual({});
});

test("a domain waiting for its TXT record puts the orange dot on Networking @002-web @FR-024", () => {
  expect(networkingPending([{ status: "pending_verification" }])).toBe(true);
  expect(networkingPending([{ status: "active" }])).toBe(false);
  expect(networkingPending([])).toBe(false);
});

test("the public or internal choice is a segmented control, not a checkbox @002-web @FR-022", async () => {
  let next: boolean | undefined;
  await renderInRouter(
    <NetworkingTab
      draft={{ ...draft, exposed: true }}
      onChange={(patch) => {
        next = patch.exposed;
      }}
      domains={[]}
      projectSlug="checkout"
      envName="production"
      serviceName="checkout-api"
    />,
  );
  fireEvent.click(screen.getByRole("radio", { name: "Internal only" }));
  expect(next).toBe(false);
});

test("Save sends only the fields that changed, and keeps the health check fields it does not show @002-web @FR-022", () => {
  const service = {
    id: "svc_1",
    envId: "env_1",
    name: "checkout-api",
    port: 8080,
    replicas: 2,
    exposed: true,
    healthCheck: { path: "/healthz", intervalSeconds: 5, timeoutSeconds: 60, threshold: 3 },
  };
  expect(updateFor(draftOf(service), service)).toEqual({});
  expect(updateFor({ ...draftOf(service), replicas: "4" }, service)).toEqual({ replicas: 4 });
  expect(updateFor({ ...draftOf(service), healthPath: "/ready" }, service)).toEqual({
    healthCheck: { path: "/ready", intervalSeconds: 5, timeoutSeconds: 60, threshold: 3 },
  });
});
