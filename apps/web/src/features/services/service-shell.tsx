import { IconRocket } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { useState } from "react";
import {
  AppShell,
  Button,
  Drawer,
  DrawerClose,
  DrawerContent,
  NavTabs,
  RoleAction,
} from "@/components";
import { useActiveOperation } from "@/features/services/active-operation";
import { DeployImageControl } from "@/features/services/deploy-image";
import { ServiceDrawer } from "@/features/services/drawer/service-drawer";
import { isOperationOver } from "@/features/services/phases";
import { routes, serviceParams } from "@/lib/routes";
import { roleAtLeast, type ServiceScope, useMyRole } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { rpcQuery } from "@/rpc/query";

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
  actions,
  children,
}: {
  scope: ServiceScope;
  current: ServiceView;
  width?: "narrow" | "wide";
  // A tab whose frame has its own primary in the header (S10 "Add domain") replaces the default actions.
  actions?: React.ReactNode;
  children: (shell: ShellContext) => React.ReactNode;
}) {
  const params = serviceParams(scope);
  const canDeploy = roleAtLeast(useMyRole(scope.orgId, scope.project.id), "deployer");
  const active = useActiveOperation(scope.service.id);
  const running = active !== undefined && !isOperationOver(active.phase);
  // S07 with no release: the overview's empty state carries "Deploy image", so the header does not repeat it (as S11
  // and S15). Same query key as the overview body, so it is one request.
  const releases = useQuery({
    ...rpcQuery(["release.list", scope.service.id], (panel: Panel) =>
      panel["release.list"]({ serviceId: scope.service.id }),
    ),
    enabled: current === "overview",
  });
  const deployInEmptyState = current === "overview" && releases.data?.length === 0 && !running;
  const [deployOpen, setDeployOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  return (
    <AppShell
      current="projects"
      width={width}
      crumbs={`${scope.project.name} / ${scope.env.name}`}
      title={scope.service.name}
      actions={
        actions ?? (
          <>
            <Button tone="secondary" size="sm" onClick={() => setDrawerOpen(true)}>
              Edit settings
            </Button>
            {!deployInEmptyState && (
              <RoleAction allowed={canDeploy} need="deployer">
                <Button
                  tone="primary"
                  size="sm"
                  disabled={running}
                  onClick={() => setDeployOpen(true)}
                >
                  Deploy image
                </Button>
              </RoleAction>
            )}
          </>
        )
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
      <Drawer open={deployOpen} onOpenChange={setDeployOpen}>
        {/* 46jL4UPz6C: the drawer "Deploy checkout-api to production"; by digest only in phase 1 (C-03), so no source switch. */}
        <DrawerContent
          icon={<IconRocket size={20} stroke={1.8} className="text-text-2" />}
          title={`Deploy ${scope.service.name} to ${scope.env.name}`}
          sub="The release that serves now keeps serving until the new one is healthy."
        >
          <div className="flex flex-col gap-3">
            <p className="text-small text-text-muted">Scalia runs the image you name by digest.</p>
            <DeployImageControl
              serviceId={scope.service.id}
              canDeploy={canDeploy}
              onAccepted={() => setDeployOpen(false)}
              cancel={
                <DrawerClose asChild>
                  <Button tone="ghost" size="sm">
                    Cancel
                  </Button>
                </DrawerClose>
              }
            />
          </div>
        </DrawerContent>
      </Drawer>
      {/* Mounted only while open: the drawer reads the service's settings and domains, which no tab needs until then. */}
      {drawerOpen && <ServiceDrawer scope={scope} open onOpenChange={setDrawerOpen} />}
    </AppShell>
  );
}
