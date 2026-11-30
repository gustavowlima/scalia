import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  DeployImageForm,
  DeployProgress,
  FailedDeploy,
  NoRelease,
} from "@/features/services/deploy-view";
import { ServiceFacts } from "@/features/services/overview";

afterEach(cleanup);

const noop = () => {};

test("a tag typed in place of a digest is refused on the image field, before any request @002-web @FR-022", () => {
  let submitted = 0;
  render(
    <DeployImageForm
      canDeploy
      pending={false}
      onSubmit={() => {
        submitted += 1;
      }}
    />,
  );
  fireEvent.change(screen.getByLabelText("Image"), { target: { value: "checkout-api:latest" } });
  fireEvent.click(screen.getByRole("button", { name: "Deploy image" }));
  const field = screen.getByLabelText("Image");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(/deploys by digest/i)).toBeTruthy();
  expect(submitted).toBe(0);
});

test("the server's ImageNotDigest is shown on the image field with its cause and fix @002-web @FR-022", () => {
  render(
    <DeployImageForm
      canDeploy
      pending={false}
      refusal={{
        tag: "ImageNotDigest",
        cause: "The image is named by a tag, not a digest.",
        fix: "Use the sha256 digest of the image.",
      }}
      onSubmit={noop}
    />,
  );
  expect(screen.getByLabelText("Image").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(/named by a tag, not a digest/)).toBeTruthy();
  expect(screen.getByText(/Use the sha256 digest/)).toBeTruthy();
});

test("a viewer sees the deploy button disabled with the role it needs @002-web @FR-016", () => {
  render(<DeployImageForm canDeploy={false} pending={false} onSubmit={noop} />);
  const button = screen.getByRole("button", { name: "Deploy image" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText("Needs deployer")).toBeTruthy();
});

test("the deploy button is disabled while the request is pending @002-web @FR-022", () => {
  render(<DeployImageForm canDeploy pending onSubmit={noop} />);
  const button = screen.getByRole("button", { name: "Deploying…" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
});

const phaseLabels: ReadonlyArray<readonly [string, string]> = [
  ["pending", "Queued"],
  ["scaling_new", "Starting new replicas"],
  ["health_wait", "Waiting for health checks"],
  ["shifting_traffic", "Shifting traffic"],
  ["done", "Done"],
];

for (const [phase, label] of phaseLabels) {
  test(`the live deploy shows ${phase} as the current phase @002-web @FR-022 @FR-013`, () => {
    render(<DeployProgress phase={phase} />);
    const current = document.querySelector('[aria-current="step"]');
    expect(current?.textContent).toContain(label);
  });
}

test("the phases before the current one are done, the ones after are pending @002-web @FR-013", () => {
  render(<DeployProgress phase="health_wait" />);
  const states = [...document.querySelectorAll("li")].map((li) => li.getAttribute("data-state"));
  expect(states).toEqual(["done", "done", "active", "pending", "pending"]);
});

test("a rolling back deploy names the release that keeps serving @002-web @FR-022", () => {
  render(<DeployProgress phase="rolling_back" keeping={41} />);
  expect(screen.getByText(/Rolling back/)).toBeTruthy();
  expect(screen.getByText(/Release 41 keeps serving traffic/)).toBeTruthy();
});

test("a rolling back deploy shows the cause the server sent, never a made-up one @002-web @FR-022", () => {
  render(
    <DeployProgress
      phase="rolling_back"
      keeping={41}
      cause={{
        tag: "HealthCheckFailed",
        cause: "Release 42 did not answer GET /healthz within 60 s.",
        fix: "Fix the handler and deploy again.",
      }}
    />,
  );
  expect(screen.getByText(/did not answer GET \/healthz/)).toBeTruthy();
  expect(screen.getByText(/Fix the handler and deploy again/)).toBeTruthy();
});

test("a service with no release says so and names the next action @002-web @FR-022", () => {
  render(<NoRelease canDeploy onDeploy={noop} />);
  expect(screen.getByText("No release yet")).toBeTruthy();
  expect(screen.getByText(/Publish an image by digest/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Deploy image" })).toBeTruthy();
});

// Bug deploy-digest-without-repository: a bare digest (no repository@) was submitted with an empty repository, which the
// contract refuses in the browser before any request, so the person saw "Something went wrong" (SC-001 e2e). It is refused on
// the field, with the reference form to use.
test("a digest with no repository is refused on the image field, with the reference form @002-web @FR-022", () => {
  let submitted = 0;
  render(
    <DeployImageForm
      canDeploy
      pending={false}
      onSubmit={() => {
        submitted += 1;
      }}
    />,
  );
  fireEvent.change(screen.getByLabelText("Image"), {
    target: { value: `sha256:${"a".repeat(64)}` },
  });
  fireEvent.click(screen.getByRole("button", { name: "Deploy image" }));
  expect(screen.getByLabelText("Image").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(/repository@sha256/)).toBeTruthy();
  expect(submitted).toBe(0);
});

// FR-059: a deploy that failed its health check shows the release that keeps serving and the new replicas' last lines.
test("a failed deploy names the release that keeps serving and shows the new replicas' last log lines @002-web @FR-059", () => {
  render(
    <FailedDeploy
      failed={4}
      keeping={3}
      lines={[
        { at: "2026-11-29T03:00:00Z", replicaId: "rel-4-0", line: "listen EADDRINUSE: port 8080" },
      ]}
    />,
  );
  expect(screen.getByText(/Release 4 failed its health check/)).toBeTruthy();
  expect(screen.getByText(/Release 3 keeps serving; traffic did not change/)).toBeTruthy();
  expect(screen.getByText(/listen EADDRINUSE: port 8080/)).toBeTruthy();
});

test("a failed release with no log line says so instead of showing an empty box @002-web @FR-059", () => {
  render(<FailedDeploy failed={2} lines={[]} />);
  expect(screen.getByText(/wrote no log line/)).toBeTruthy();
});

test("S07 the service facts show the replicas the service asks for, and the automatic address @002-web @FR-022", () => {
  render(
    <ServiceFacts
      serving={{ number: 4, imageDigest: `sha256:${"a".repeat(64)}` }}
      running={false}
      replicas={3}
      address="checkout-api.btb.dev"
    />,
  );
  expect(screen.getByText("Replicas")).toBeTruthy();
  expect(screen.getByText("3 replicas")).toBeTruthy();
  expect(screen.getByText("checkout-api.btb.dev")).toBeTruthy();
});
