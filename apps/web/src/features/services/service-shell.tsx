import type * as React from "react";
import { useState } from "react";
import {
  AppShell,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  NavTabs,
  RoleAction,
} from "@/components";
import { useActiveOperation } from "@/features/services/active-operation";
import { DeployImageControl } from "@/features/services/deploy-image";
import { ServiceDrawer } from "@/features/services/drawer/service-drawer";
import { isOperationOver } from "@/features/services/phases";
import { routes, serviceParams } from "@/lib/routes";
import { roleAtLeast, type ServiceScope, useMyRole } from "@/lib/scope";

export type ServiceView = "overview" | "releases" | "logs" | "domains";

export type ShellContext = {
  // The operation running on the service, followed once here for the whole page (one watch stream).
  readonly active: ReturnType<typeof useActiveOperation>;
  readonly canDeploy: boolean;
  readonly openDeploy: () => void;
};

// The frame of every view of one service (b_fFtJRYne, heq5DawJqO): the header actions "Edit settings" and
// "Deploy image", and the tabs Overview, Releases, Logs and metrics, Domains (Edge and Scale are not in phase 1).
// The deploy dialog and the settings drawer live here, so every tab opens them the same way.
export function ServiceShell({
  scope,
  current,
  width = "narrow",
  children,
}: {
  scope: ServiceScope;
  current: ServiceView;
  width?: "narrow" | "wide";
  children: (shell: ShellContext) => React.ReactNode;
}) {
  const params = serviceParams(scope);
  const canDeploy = roleAtLeast(useMyRole(scope.orgId, scope.project.id), "deployer");
  const active = useActiveOperation(scope.service.id);
  const running = active !== undefined && !isOperationOver(active.phase);
  const [deployOpen, setDeployOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  return (
    <AppShell
      current="projects"
      width={width}
      crumbs={`${scope.project.name} / ${scope.env.name}`}
      title={scope.service.name}
      actions={
        <>
          <Button tone="secondary" size="sm" onClick={() => setDrawerOpen(true)}>
            Edit settings
          </Button>
          <RoleAction allowed={canDeploy} need="deployer">
            <Button tone="primary" size="sm" disabled={running} onClick={() => setDeployOpen(true)}>
              Deploy image
            </Button>
          </RoleAction>
        </>
      }
    >
      <NavTabs
        label="Service views"
        items={[
          { label: "Overview", target: routes.service(params), current: current === "overview" },
          {
            label: "Releases",
            target: routes.serviceReleases(params),
            current: current === "releases",
          },
          {
            label: "Logs and metrics",
            target: routes.serviceLogs(params),
            current: current === "logs",
          },
          {
            label: "Domains",
            target: routes.serviceDomains(params),
            current: current === "domains",
          },
        ]}
      />
      {children({ active, canDeploy, openDeploy: () => setDeployOpen(true) })}
      <Dialog open={deployOpen} onOpenChange={setDeployOpen}>
        <DialogContent
          title="Deploy image"
          description="Scalia runs the image you name by digest. The release that serves now keeps serving until the new one is healthy."
          actions={
            <DialogClose asChild>
              <Button tone="ghost" size="sm">
                Cancel
              </Button>
            </DialogClose>
          }
        >
          <DeployImageControl
            serviceId={scope.service.id}
            canDeploy={canDeploy}
            onAccepted={() => setDeployOpen(false)}
          />
        </DialogContent>
      </Dialog>
      {/* Mounted only while open: the drawer reads the service's settings and domains, which no tab needs until then. */}
      {drawerOpen && <ServiceDrawer scope={scope} open onOpenChange={setDrawerOpen} />}
    </AppShell>
  );
}
