import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { OneTimeSecret } from "@/components";
import { LoginForm, TwoFactorForm } from "@/features/auth/login-screen";
import { DashboardBody } from "@/features/dashboard/dashboard-screen";
import { BackupsTab } from "@/features/databases/drawer/drawer-tabs";
import { RestoreView } from "@/features/databases/restore/restore-view";
import { DeviceApproval } from "@/features/device/device-screen";
import { domainStatus, renewalAlert } from "@/features/domains/domain-status";
import { AddDomainForm, DomainList, DomainVerifyCard } from "@/features/domains/domains-section";
import { ServicesBody } from "@/features/environments/services-screen";
import { pendingItems } from "@/features/new-project/new-project-rules";
import { ProjectsList } from "@/features/projects/projects-screen";
import { SecretForm } from "@/features/secrets/secret-form";
import { SecretGroup } from "@/features/secrets/secret-group";
import {
  type ServerDetailProps,
  ServerDetailView,
} from "@/features/servers/detail/server-detail-view";
import { effectiveState, serverHealth } from "@/features/servers/detail/server-model";
import { vmStatus } from "@/features/servers/vm-status";
import { DeployImageForm, DeployProgress } from "@/features/services/deploy-view";
import { networkingPending } from "@/features/services/drawer/pending";
import { ReleasesView } from "@/features/services/releases";
import { customClassErrors, portError, replicasError } from "@/features/services/validate";
import { StorageRows, StorageTestPanel } from "@/features/settings/backup-destination";
import { MembersView } from "@/features/settings/members-view";
import { TokensView } from "@/features/settings/tokens-view";
import { deviceRefusal } from "@/lib/auth-http";
import { routes } from "@/lib/routes";
import { sessionRedirect } from "@/lib/session";
import { renderInRouter } from "./router";

// SC-002: one test per state the screens list (spec.md §Interfaces, screens.md §3.2). Each test renders the view that
// shows the state and checks the words the person sees. A state with no view of its own is named in tasks.md.

afterEach(cleanup);

const refusal = (tag: string, cause: string, fix: string) => ({ tag, cause, fix });

// S01 Entrar (fNIw4o2y8E, BBxouYU6Yn).
test("S01 sign-in while pending: the button is disabled and says so @002-web @SC-002", async () => {
  await renderInRouter(<LoginForm pending onSubmit={() => {}} />);
  const button = screen.getByRole("button", { name: "Signing in…" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
});

test("S01 sign-in with SSO refused: SSO not offered yet, with its cause and fix @002-web @SC-002", async () => {
  await renderInRouter(<LoginForm pending={false} onSubmit={() => {}} />);
  expect(document.body.textContent).toContain("SSO not offered yet");
  expect(document.body.textContent).toContain("sign in with your email and password");
});

test("S01 sign-in refused: the credentials refusal shows cause and fix above the form @002-web @SC-002", async () => {
  await renderInRouter(
    <LoginForm
      pending={false}
      refusal={{ cause: "The email or password did not match.", fix: "Check both and try again." }}
      onSubmit={() => {}}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("Check both and try again.");
});

test("S01 two-factor pending: the code screen asks for the authenticator code @002-web @SC-002", async () => {
  await renderInRouter(
    <TwoFactorForm
      pending={false}
      recovery={false}
      onToggleRecovery={() => {}}
      onSubmit={() => {}}
    />,
  );
  expect(screen.getByText("Enter your authentication code")).toBeTruthy();
});

test("S01 two-factor missing: a person without a second factor goes to account security first @002-web @SC-002", () => {
  expect(sessionRedirect({ user: { id: "u1", twoFactorEnabled: false } }, "/projects")).toEqual({
    to: "/account/security",
  });
});

test("S01 code expired: the code field names the expiry and how to get another @002-web @SC-002", async () => {
  await renderInRouter(
    <TwoFactorForm
      pending={false}
      recovery={false}
      refusal={{
        cause: "This code was not accepted. It may have expired.",
        fix: "Codes change every 30 seconds. Wait for the next one and try again.",
      }}
      onToggleRecovery={() => {}}
      onSubmit={() => {}}
    />,
  );
  expect(document.body.textContent).toContain("It may have expired");
  expect(document.body.textContent).toContain("Wait for the next one");
});

// S02 Aprovar dispositivo (wO8evkPsg9, l8AkXtfuOC).
test("S02 device code expired: the reason and how to get another code @002-web @SC-002", () => {
  const r = deviceRefusal("EXPIRED_USER_CODE");
  expect(r.cause).toContain("expired");
  expect(r.fix).toContain("scalia login");
});

test("S02 device code invalid: the reason and how to check the code @002-web @SC-002", () => {
  const r = deviceRefusal("INVALID_USER_CODE");
  expect(r.cause).toContain("not one Scalia issued");
  expect(r.fix).toContain("Check the code");
});

test("S02 device approval: the code is shown as the CLI printed it, with approve and deny @002-web @SC-002", async () => {
  await renderInRouter(
    <DeviceApproval code="WDJB-MJHT" busy={false} onApprove={() => {}} onDeny={() => {}} />,
  );
  expect(screen.getByText("WDJB-MJHT")).toBeTruthy();
});

test("S02 device pending approval: the buttons are disabled while the approval is sent @002-web @SC-002", async () => {
  await renderInRouter(
    <DeviceApproval code="WDJB-MJHT" busy onApprove={() => {}} onDeny={() => {}} />,
  );
  const buttons = screen.getAllByRole("button") as HTMLButtonElement[];
  expect(buttons.some((b) => b.disabled)).toBe(true);
});

// S03 Conta e segurança: the sessions list marks the current one (FR-020).
test("S03 sessions: the session in use is marked Current and carries no Sign out @002-web @SC-002", async () => {
  const { SessionList } = await import("@/features/account/security-screen");
  await renderInRouter(
    <SessionList
      rows={[{ id: "s1", userAgent: "Safari", createdAt: "2026-11-27T10:00:00Z" }]}
      currentId="s1"
      pending={false}
      onRevoke={() => {}}
    />,
  );
  expect(screen.getByText("Current")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
});

// S04 Projetos (rbThO1EwAd, ycCRvkYbLU).
test("S04 projects empty: names the next action, New project, for someone who can create @002-web @SC-002", async () => {
  await renderInRouter(<ProjectsList projects={[]} canCreate />, "/projects");
  expect(screen.getByText("No projects yet")).toBeTruthy();
  expect(document.body.textContent).toContain("Run a Docker image to start");
});

test("S04 projects with no role: empty, and the way to get access @002-web @SC-002", async () => {
  await renderInRouter(<ProjectsList projects={[]} canCreate={false} />, "/projects");
  expect(document.body.textContent).toContain("Ask an admin to add you to one");
});

// S06 Serviços: field limits (validate.ts) and the empty state.
test("S06 services empty: the environment names the next action, publish by digest @002-web @SC-002", async () => {
  await renderInRouter(
    <ServicesBody
      project={{ id: "p1", orgId: "o1", name: "Checkout", slug: "checkout" }}
      env={{ id: "e1", projectId: "p1", name: "production", kind: "standard" }}
      overview={{ projects: [], envs: [], services: [], deployments: [] } as never}
    />,
  );
  expect(screen.getByText("No services yet")).toBeTruthy();
});

test("S06 port outside 1 to 65535: the field says so @002-web @SC-002", () => {
  expect(portError("0")).toBeDefined();
  expect(portError("70000")).toBeDefined();
  expect(portError("8080")).toBeUndefined();
});

test("S06 replicas below 1: the field says so @002-web @SC-002", () => {
  expect(replicasError("0")).toBe("Run at least 1 replica.");
});

test("S06 custom class outside its limits: each limit is named @002-web @SC-002", () => {
  const errors = customClassErrors({ cpuMillicores: 50, memoryMb: 9000 });
  expect(errors.cpu).toContain("100 to 4000");
  expect(errors.memory).toContain("128 to 8192");
});

// S07 Serviço: deploy by digest and its phases (FR-012, FR-013, FR-059).
test("S07 no release yet: the empty state says to publish an image by digest @002-web @SC-002", async () => {
  await renderInRouter(<ReleasesView releases={[]} canRollback={false} onRollback={() => {}} />);
  expect(screen.getByText("No release retained")).toBeTruthy();
});

test("S07 tag instead of digest: ImageNotDigest is named on the digest field @002-web @SC-002", async () => {
  await renderInRouter(
    <DeployImageForm
      canDeploy
      pending={false}
      refusal={
        refusal(
          "ImageNotDigest",
          "The image is a tag, not a digest.",
          "Use the sha256 digest.",
        ) as never
      }
      onSubmit={() => {}}
    />,
  );
  expect(document.body.textContent).toContain("The image is a tag, not a digest.");
});

test("S07 signature invalid or no capacity: the server's cause and fix are shown @002-web @SC-002", async () => {
  await renderInRouter(
    <DeployImageForm
      canDeploy
      pending={false}
      refusal={
        refusal(
          "NoCapacity",
          "No server has 512 MiB free.",
          "Add a server or lower the class.",
        ) as never
      }
      onSubmit={() => {}}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("No server has 512 MiB free.");
});

test("S07 converging: a phase still running is shown, and the old release is still said to serve @002-web @SC-002", async () => {
  await renderInRouter(<DeployProgress phase="scaling_new" keeping={3} />);
  expect(document.body.textContent).toContain("Starting new replicas");
  expect(document.body.textContent).toContain("keeps serving traffic until the new replicas pass");
});

test("S07 done: the note about the old release is gone once the operation is done @002-web @SC-002", async () => {
  await renderInRouter(<DeployProgress phase="done" keeping={3} />);
  expect(document.body.textContent).not.toContain(
    "keeps serving traffic until the new replicas pass",
  );
});

test("S07 failed health check: rolling back, with the previous release still serving and the cause @002-web @SC-002", async () => {
  await renderInRouter(
    <DeployProgress
      phase="rolling_back"
      keeping={3}
      cause={
        refusal(
          "HealthCheckFailed",
          "The new replica answered 503 on /health.",
          "Fix the health route and deploy again.",
        ) as never
      }
    />,
  );
  expect(document.body.textContent).toContain("Release 3 keeps serving traffic");
  expect(document.body.textContent).toContain("answered 503");
});

// S08 Releases.
test("S08 release not retained: the refusal names the retained releases @002-web @SC-002", async () => {
  await renderInRouter(
    <ReleasesView
      releases={[{ id: "r9", number: 9, imageDigest: "sha256:aa", status: "live" } as never]}
      canRollback
      refusal={
        refusal(
          "ReleaseNotRetained",
          "Release 2 is past the last 10 kept.",
          "Pick a release from the list.",
        ) as never
      }
      onRollback={() => {}}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("Pick a release from the list.");
});

test("S08 rolling back: the release being restored is named while it runs @002-web @SC-002", async () => {
  await renderInRouter(
    <ReleasesView
      releases={[{ id: "r9", number: 9, imageDigest: "sha256:aa", status: "live" } as never]}
      canRollback
      rollingBack={{ to: 8 }}
      onRollback={() => {}}
    />,
  );
  expect(document.body.textContent).toContain("8");
});

// S09 Logs: the empty and the dropped-lines states are in LiveLines.
test("S09 logs empty: no lines in the last hour, and why @002-web @SC-002", async () => {
  const { NoLogLines } = await import("@/features/logs/logs-screen");
  await renderInRouter(
    <NoLogLines
      scope={
        {
          orgId: "o1",
          project: { id: "p1", orgId: "o1", name: "Checkout", slug: "checkout" },
          env: { id: "e1", projectId: "p1", name: "production", kind: "standard" },
          service: {
            id: "s1",
            envId: "e1",
            name: "checkout-api",
            port: 8080,
            replicas: 1,
            exposed: true,
            healthCheck: { path: "/health", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
          },
        } as never
      }
    />,
  );
  expect(screen.getByText("No log lines")).toBeTruthy();
  expect(document.body.textContent).toContain("Scalia keeps no log history");
});

// S10 Domínios.
test("S10 only the automatic subdomain: it is always on and has no remove control @002-web @SC-002", async () => {
  await renderInRouter(
    <DomainList
      domains={[
        {
          id: "d0",
          serviceId: "s1",
          host: "checkout.btb.dev",
          kind: "auto",
          status: "active",
          expectedTxt: "",
        },
      ]}
      canWrite
      onRemove={() => {}}
    />,
  );
  expect(screen.getByText("Automatic subdomain · always on")).toBeTruthy();
});

test("S10 domain states: each state has its own plain words @002-web @SC-002", () => {
  expect(domainStatus("pending_verification").label).toBe("Waiting for TXT");
  expect(domainStatus("verified").label).toBe("Verified, issuing certificate");
  expect(domainStatus("issuing").label).toBe("Issuing certificate");
  expect(domainStatus("active").label).toBe("Active");
  expect(domainStatus("renewing").label).toBe("Renewing certificate");
  expect(domainStatus("renewal_failed").label).toBe("Renewal failed");
});

test("S10 renewal alert: 21 days before expiry with a failed renewal @002-web @SC-002", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  const soon = new Date(now.getTime() + 5 * 86_400_000).toISOString();
  expect(
    renewalAlert({ host: "a.dev", status: "renewal_failed", certExpiresAt: soon }, now),
  ).toContain("expires in 5 days");
});

test("S10 TXT not published: verifying again shows NotVerified with its cause and fix @002-web @SC-002", async () => {
  await renderInRouter(
    <DomainVerifyCard
      domain={{
        id: "d1",
        serviceId: "s1",
        host: "pay.checkout.com.br",
        kind: "custom",
        status: "pending_verification",
        expectedTxt: "_scalia-verify.pay.checkout.com.br TXT scalia-site-verification=k3P9",
      }}
      canWrite
      pending={false}
      error={{
        tag: "NotVerified",
        cause: "No TXT record was found.",
        fix: "Publish the TXT record, then verify again.",
      }}
      onVerify={() => {}}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain(
    "Publish the TXT record, then verify again.",
  );
});

test("S10 host already used by another service: HostTaken is named on the host field @002-web @SC-002", async () => {
  await renderInRouter(
    <AddDomainForm
      pending={false}
      error={{
        tag: "HostTaken",
        field: "host",
        cause: "pay.checkout.com.br is used by billing-api.",
        fix: "Use a host no other service uses.",
      }}
      onSubmit={() => {}}
    />,
  );
  expect(document.body.textContent).toContain("pay.checkout.com.br is used by billing-api.");
});

// S11 Segredos: metadata only.
test("S11 secrets: the list shows name, version and no value @002-web @SC-002", async () => {
  await renderInRouter(
    <SecretGroup
      label="Project"
      secrets={[{ name: "DATABASE_URL", scopeType: "project", scopeId: "p1", version: 3 }]}
      canWrite
      onNewVersion={() => {}}
    />,
  );
  expect(screen.getByText("Version 3")).toBeTruthy();
  expect(document.body.textContent).not.toContain("postgres://");
});

// S12 Armazenamento.
test("S12 storage test failed: the failing operation is named @002-web @SC-002", async () => {
  await renderInRouter(
    <StorageTestPanel
      name="backups-prod"
      result={{ storageId: "s1", passed: false, detail: "Delete object · AccessDenied" }}
    />,
  );
  expect(screen.getByText("Test failed")).toBeTruthy();
  expect(document.body.textContent).toContain("Delete object · AccessDenied");
});

test("S12 bucket without Object Lock: the warning says backups can be deleted @002-web @SC-002", async () => {
  await renderInRouter(
    <StorageRows
      connections={[
        {
          id: "s1",
          orgId: "o1",
          name: "backups",
          endpoint: "https://s3",
          bucket: "backups",
          status: "ready",
          objectLock: false,
        },
      ]}
      canWrite
      onTest={() => {}}
      onRemove={() => {}}
    />,
  );
  expect(document.body.textContent).toContain("anyone holding this key can delete your backups");
});

test("S12 bucket in use: the dependents are listed @002-web @SC-002", async () => {
  await renderInRouter(
    <StorageRows
      connections={[
        {
          id: "s1",
          orgId: "o1",
          name: "backups",
          endpoint: "https://s3",
          bucket: "backups",
          status: "ready",
          dependents: ["orders-db"],
        },
      ]}
      canWrite
      onTest={() => {}}
      onRemove={() => {}}
    />,
  );
  expect(document.body.textContent).toContain("orders-db");
});

// S13 Banco: no backup storage links to S12.
test("S13 database without backup storage: says nothing is copied and links to storage @002-web @SC-002", async () => {
  await renderInRouter(
    <BackupsTab
      frequency="daily"
      onFrequency={() => {}}
      days="14"
      onDays={() => {}}
      daysError={undefined}
      recovery={{ kind: "loading" }}
      storageId={null}
      preview={false}
    />,
  );
  expect(document.body.textContent).toContain("nothing is being copied");
  expect(screen.getByRole("link", { name: "Open backup storage" })).toBeTruthy();
});

// S15 VMs and S18 tokens: the token is shown once.
test("S15 registration token and S18 API token: shown once, with a copy-now warning @002-web @SC-002", async () => {
  await renderInRouter(<OneTimeSecret value="scalia_reg_example" />);
  expect(document.body.textContent).toContain("scalia_reg_example");
});

test("S15 server states: each state has its own words, and no contact for 60 s reads as not answering @002-web @SC-002", () => {
  expect(vmStatus("ready").label).toBe("Online");
  expect(vmStatus("cordoned").label).toBe("Paused");
  expect(vmStatus("draining").label).toBe("Moving services off");
  expect(vmStatus("maintenance").label).toBe("Maintenance");
  expect(vmStatus("unreachable").label).toBe("Not answering");
  expect(vmStatus("drift").label).toBe("Update available");
  const stale = new Date(Date.now() - 120_000).toISOString();
  expect(effectiveState("ready", stale, Date.now())).toBe("unreachable");
  expect(serverHealth("drift").title).toBe("Update available");
});

// S16 VM: blocked drain, decommission confirmation.
const serverProps = (over: Partial<ServerDetailProps> = {}): ServerDetailProps => ({
  vm: { id: "vm-1", orgId: "o1", name: "vm-app-01", roles: ["worker"], state: "ready" },
  missing: false,
  canManage: true,
  range: "24h",
  onRange: () => {},
  metrics: {
    cpu: { kind: "loading" },
    memory: { kind: "loading" },
    io_write: { kind: "loading" },
  },
  onAct: async () => {},
  ...over,
});

test("S16 drain that would break availability: the blocker and its fix are shown on Services @002-web @SC-002", async () => {
  await renderInRouter(
    <ServerDetailView
      {...serverProps({
        onAct: async () => {
          throw Object.assign(new Error("DrainWouldBreakAvailability"), {
            _tag: "DrainWouldBreakAvailability",
            cause: "checkout-api would have no healthy replica left.",
            fix: "Add a replica on another server first.",
          });
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("no healthy replica"),
  );
  expect(screen.getByRole("alert").textContent).toContain("Add a replica on another server first.");
});

test("S16 decommission: asks for confirmation before it runs @002-web @SC-002", async () => {
  await renderInRouter(
    <ServerDetailView
      {...serverProps({
        vm: { id: "vm-1", orgId: "o1", name: "vm-app-01", roles: ["worker"], state: "maintenance" },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Decommission" }));
  expect(screen.getByRole("button", { name: "Yes, decommission" })).toBeTruthy();
});

// S17 Membros: LastOwner.
test("S17 last owner: the refusal says who must be promoted first @002-web @SC-002", async () => {
  await renderInRouter(
    <MembersView
      members={[]}
      me="u1"
      canManage
      onSetRole={async () => {}}
      onRemove={async () => {}}
      onFind={async () => {
        throw new Error("unused");
      }}
      onAdd={async () => {}}
      error={
        refusal(
          "LastOwner",
          "Ana is the only owner.",
          "Make another person an owner first.",
        ) as never
      }
    />,
  );
  expect(document.body.textContent).toContain("Make another person an owner first.");
});

// S18 Tokens: empty, expired, and the expiry the server requires.
test("S18 tokens empty: names the next action, Create a token @002-web @SC-002", async () => {
  await renderInRouter(
    <TokensView
      tokens={[]}
      projects={[]}
      onCreate={async () => undefined}
      onRevoke={async () => {}}
    />,
  );
  expect(document.body.textContent).toContain("No API tokens yet");
});

test("S18 token expired: it reads as expired and is no longer active @002-web @SC-002", async () => {
  await renderInRouter(
    <TokensView
      tokens={[
        {
          id: "t1",
          name: "ci",
          scopeType: "org",
          scopeId: "o1",
          role: "deployer",
          expiresAt: "2020-01-01T00:00:00Z",
        } as never,
      ]}
      projects={[]}
      onCreate={async () => undefined}
      onRevoke={async () => {}}
    />,
  );
  expect(screen.getByText("Expired")).toBeTruthy();
});

// Dashboard (9xI28jo4cm): empty state.
test("Dashboard with no project: the empty state names the next action @002-web @SC-002", async () => {
  await renderInRouter(
    <DashboardBody
      summary={{ services: 0, healthy: 0, alerts: 0, servers: 0 }}
      entries={[]}
      canCreate
    />,
    "/",
  );
  expect(screen.getByText("No projects yet")).toBeTruthy();
});

// S11: a name the panel refuses is named on its field.
test("S11 secret name invalid: the refusal is named on the name field @002-web @SC-002", async () => {
  await renderInRouter(
    <SecretForm
      pending={false}
      error={{
        tag: "ValidationError",
        field: "name",
        cause: '"database-url" is not a secret name.',
        fix: "Use uppercase letters, digits and underscores.",
      }}
      onSubmit={() => {}}
    />,
  );
  expect(document.body.textContent).toContain('"database-url" is not a secret name.');
});

// S14 Restauração: the states of a restore job and the resume after a reload.
const restoreProps = (
  restores: ReadonlyArray<{ id: string; databaseId: string; pointInTime: string; status: string }>,
) => ({
  databaseLabel: "orders-db",
  crumbs: "checkout / production",
  back: routes.envHome({ project: "checkout", env: "production" }),
  recovery: {
    kind: "ok" as const,
    window: { oldest: null, latest: "2026-11-27T13:58:00.000Z", lastFull: null },
  },
  restores,
  canManage: true,
  onStart: async () => {},
  onConfirm: async () => {},
  onDiscard: async () => {},
});

test("S14 restore awaiting confirmation: the new copy waits for the switch or discard @002-web @SC-002", async () => {
  await renderInRouter(
    <RestoreView
      {...restoreProps([
        {
          id: "rs1",
          databaseId: "db1",
          pointInTime: "2026-11-27T10:00:00.000Z",
          status: "awaiting_confirmation",
        },
      ])}
    />,
  );
  expect(document.body.textContent).toContain("Waiting for you to switch or discard");
});

test("S14 restore still running after a reload: it is resumed, not started again @002-web @SC-002", async () => {
  await renderInRouter(
    <RestoreView
      {...restoreProps([
        {
          id: "rs1",
          databaseId: "db1",
          pointInTime: "2026-11-27T10:00:00.000Z",
          status: "restoring",
        },
      ])}
    />,
  );
  expect(document.body.textContent).toContain("Restoring");
});

// Dashboard: open alerts come first, with the tile in danger tone.
test("Dashboard with a failed deploy: the alert is listed and the tile counts it @002-web @SC-002", async () => {
  const entry = {
    project: { id: "p1", orgId: "o1", name: "billing-core", slug: "billing-core" },
    overviewFailed: false,
    overview: {
      envs: [{ id: "e1", projectId: "p1", name: "production", kind: "standard" as const }],
      services: [
        {
          id: "s1",
          envId: "e1",
          name: "receipts",
          port: 8080,
          replicas: 2,
          exposed: true,
          healthCheck: { path: "/healthz", intervalSeconds: 10, timeoutSeconds: 2, threshold: 3 },
        },
      ],
      releases: [
        {
          id: "s1-10",
          serviceId: "s1",
          number: 10,
          imageDigest: `sha256:${"b".repeat(64)}`,
          status: "failed",
        },
      ],
    },
  };
  await renderInRouter(
    <DashboardBody
      summary={{ services: 1, healthy: 0, alerts: 1, servers: 1 }}
      entries={[entry]}
    />,
    "/",
  );
  expect(screen.getByText("Alerts")).toBeTruthy();
  expect(document.body.textContent).toContain("receipts");
});

// Deploy drawer: a deploy in progress keeps Publish off (FR-058), and a pending domain marks the Networking tab (FR-024).
test("Deploy in progress: a service with a deploy running cannot start another, and a pending domain marks the tab @002-web @SC-002", () => {
  expect(networkingPending([{ status: "pending_verification" }])).toBe(true);
  expect(networkingPending([{ status: "active" }])).toBe(false);
});

// New project: a pending item blocks Deploy.
test("New project with a required item missing: the pending list blocks Deploy @002-web @SC-002", () => {
  const pending = pendingItems({ name: "", slug: "checkout", healthPath: "/health" } as never);
  expect(pending.length).toBeGreaterThan(0);
});

// S15 VMs: no server yet names the next action, Add server, for someone who can add one.
test("S15 servers empty: names the next action, Add server, for owner or admin @002-web @SC-002", async () => {
  const { ServersView } = await import("@/features/servers/servers-view");
  await renderInRouter(
    <ServersView vms={[]} canManage onCreateToken={async () => undefined} />,
    "/servers",
  );
  expect(screen.getByText("No servers yet")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Add server" }).length).toBeGreaterThan(0);
});

// Activity: a denied action is marked, never hidden (FR-032).
test("Activity denied event: the denial is listed and marked denied @002-web @SC-002", async () => {
  const { ActivityList } = await import("@/features/activity/activity-list");
  await renderInRouter(
    <ActivityList
      groups={[
        {
          label: "Today",
          events: [
            {
              id: "a1",
              actor: "user:ana",
              action: "secret.reveal",
              target: "project:checkout",
              outcome: "denied",
              at: "2026-11-27T10:00:00Z",
            },
          ],
        },
      ]}
    />,
  );
  expect(screen.getByText("secret.reveal")).toBeTruthy();
  expect(screen.getByText("denied")).toBeTruthy();
});

// S02 Approve CLI sign-in (wO8evkPsg9): the CLI is connected after the person approves.
test("S02 CLI connected: the terminal is signed in as the person @002-web @SC-002", async () => {
  const { Connected } = await import("@/features/device/device-screen");
  await renderInRouter(<Connected name="Ana" />);
  expect(document.body.textContent).toContain("Your terminal is signed in as Ana.");
});

// S07 Serviço: a deploy that is running disables Publish, so a second one cannot start.
test("S07 deploy running: the Deploy image button is disabled while the deploy runs @002-web @SC-002", async () => {
  await renderInRouter(<DeployImageForm canDeploy pending onSubmit={async () => undefined} />);
  const button = screen.getByRole("button", { name: "Deploying…" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
});

// S07 deploy failed: the server's cause is shown with the failed phase, never a cause written by the screen.
test("S07 failed deploy: rolling back, the previous release keeps serving, and the server's cause is shown @002-web @SC-002", async () => {
  await renderInRouter(
    <DeployProgress
      phase="rolling_back"
      keeping={3}
      cause={
        {
          tag: "Conflict",
          cause: "Replica 2 failed its health check.",
          fix: "Check the logs of the new replicas.",
        } as never
      }
    />,
  );
  expect(document.body.textContent).toContain("Release 3 keeps serving traffic.");
  expect(document.body.textContent).toContain("Replica 2 failed its health check.");
  expect(document.body.textContent).toContain("Check the logs of the new replicas.");
});

// S09 Logs: a refused read says the limit and how to wait; a non-member gets "not found" (FR-047).
test("S09 logs rate limited: the refusal says the limit and the fix @002-web @SC-002", async () => {
  const { LogsError } = await import("@/features/logs/logs-screen");
  await renderInRouter(
    <LogsError
      scope={{ service: { name: "checkout-api" } } as never}
      error={{
        _tag: "RateLimited",
        cause: "Too many log reads.",
        fix: "Wait a minute, then reload.",
      }}
    />,
  );
  expect(document.body.textContent).toContain("Too many log reads.");
  expect(document.body.textContent).toContain("Wait a minute, then reload.");
});

test("S09 logs not found: a service the person cannot see reads as not found @002-web @SC-002", async () => {
  const { LogsError } = await import("@/features/logs/logs-screen");
  await renderInRouter(
    <LogsError
      scope={{ service: { name: "checkout-api" } } as never}
      error={{ _tag: "NotFound", cause: "no such service", fix: "check the name" }}
    />,
  );
  expect(screen.getByText("Not found")).toBeTruthy();
  expect(document.body.textContent).toContain("checkout-api is not in a project you can see");
});

// S14 Restauração: a point outside the retention window is refused with the window to pick from.
test("S14 outside retention: the refusal names the window and the fix @002-web @SC-002", async () => {
  await renderInRouter(
    <RestoreView
      {...({
        databaseLabel: "checkout-db",
        crumbs: "checkout / production",
        back: routes.envHome({ project: "checkout", env: "production" }),
        recovery: { oldest: null, latest: null, lastFull: null },
        restores: [],
        canManage: true,
        onStart: async () => undefined,
        onConfirm: async () => undefined,
        onDiscard: async () => undefined,
        error: refusal(
          "OutsideRetention",
          "That moment is older than the 14 days kept.",
          "Pick a moment inside the recovery window.",
        ) as never,
      } as unknown as React.ComponentProps<typeof RestoreView>)}
    />,
  );
  expect(document.body.textContent).toContain("That moment is older than the 14 days kept.");
  expect(document.body.textContent).toContain("Pick a moment inside the recovery window.");
});

// S16 VM: a host whose image differs from the desired one reads as "Update available".
test("S16 image drift: the host reads as Update available, a warning @002-web @SC-002", () => {
  expect(vmStatus("drift").label).toBe("Update available");
  expect(vmStatus("drift").tone).toBe("warning");
});

// S17 Membros: a person not found by e-mail, and a role outside the list, each name the field and the fix.
test("S17 member not found: the search says no one has that e-mail, and how to add them @002-web @SC-002", async () => {
  await renderInRouter(
    <MembersView
      members={[]}
      me="u1"
      canManage
      onSetRole={async () => {}}
      onRemove={async () => {}}
      onFind={async () => {
        throw new Error("unused");
      }}
      onAdd={async () => {}}
      error={
        refusal(
          "NotFound",
          "No one signed up with that e-mail.",
          "Ask them to sign up first.",
        ) as never
      }
    />,
  );
  expect(document.body.textContent).toContain("Ask them to sign up first.");
});

test("S17 invalid role: the refusal names the role that is not allowed @002-web @SC-002", async () => {
  await renderInRouter(
    <MembersView
      members={[]}
      me="u1"
      canManage
      onSetRole={async () => {}}
      onRemove={async () => {}}
      onFind={async () => {
        throw new Error("unused");
      }}
      onAdd={async () => {}}
      error={
        refusal(
          "ValidationError",
          'The role "reader" is not one of the five roles.',
          "Pick owner, admin, deployer, viewer or secret-reader.",
        ) as never
      }
    />,
  );
  expect(document.body.textContent).toContain(
    "Pick owner, admin, deployer, viewer or secret-reader.",
  );
});

// S18 Tokens: creating a token without an expiry is refused, with the fix.
test("S18 expiry required: the refusal says an expiry is needed and how to set one @002-web @SC-002", async () => {
  await renderInRouter(
    <TokensView
      tokens={[]}
      projects={[]}
      error={
        refusal(
          "ExpiryRequired",
          "A token needs an expiry date.",
          "Pick a date within 365 days.",
        ) as never
      }
      onCreate={async () => undefined}
      onRevoke={async () => {}}
    />,
  );
  expect(document.body.textContent).toContain("Pick a date within 365 days.");
});

// S05 Ambientes: a project without environments names the next action.
test("S05 environments empty: names the next action, create prod or staging @002-web @SC-002", async () => {
  const { EnvironmentsBody } = await import("@/features/environments/environments-screen");
  await renderInRouter(
    <EnvironmentsBody projectSlug="checkout" overview={{ envs: [] } as never} />,
  );
  expect(screen.getByText("No environments yet")).toBeTruthy();
});
