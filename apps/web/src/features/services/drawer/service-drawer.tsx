import type { ServiceUpdateRequest } from "@scalia/contracts";
import { IconBrandDocker } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  Button,
  Drawer,
  DrawerContent,
  ErrorNotice,
  RoleAction,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components";
import { type Draft, draftOf, updateFor } from "@/features/services/drawer/draft";
import { networkingPending } from "@/features/services/drawer/pending";
import { DeployTab, NetworkingTab, ScaleTab, SourceTab } from "@/features/services/drawer/tabs";
import { ServiceVariables } from "@/features/services/drawer/variables";
import { portError, replicasError, secondsError } from "@/features/services/validate";
import { choiceOf } from "@/lib/choice";
import { roleAtLeast, type ServiceScope, useMyRole } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

type TabKey = "source" | "networking" | "scale" | "deploy" | "variables";
const TAB_KEYS: ReadonlyArray<TabKey> = ["source", "networking", "scale", "deploy", "variables"];

// The service drawer (DESIGN.md: service configuration in a Drawer with tabs). Save sends only what changed.
// Errors on a field stop the save; the server's refusal is shown above the tabs.
export function ServiceDrawer({
  scope,
  open,
  onOpenChange,
}: {
  scope: ServiceScope;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const service = scope.service;
  const serviceId = service.id;
  const queryClient = useQueryClient();
  const role = useMyRole(scope.orgId, scope.project.id);
  const canEdit = roleAtLeast(role, "deployer");
  const domains = useQuery(
    rpcQuery(["domain.list", serviceId], (panel: Panel) => panel["domain.list"]({ serviceId })),
  );
  const [tab, setTab] = useState<TabKey>("source");
  const [draft, setDraft] = useState<Draft>(() => draftOf(service));
  const [refusal, setRefusal] = useState<UiError | undefined>(undefined);

  // Each time the drawer opens (or the service it shows changes) it starts from what the panel holds now, not from an
  // earlier unsaved edit. Adjusted during render, as React advises for state that follows a prop.
  const [synced, setSynced] = useState({ open, service });
  if (synced.open !== open || synced.service !== service) {
    setSynced({ open, service });
    if (open) {
      setDraft(draftOf(service));
      setRefusal(undefined);
    }
  }

  const save = rpcMutation(
    (panel: Panel, input: ServiceUpdateRequest) => panel["service.update"](input),
    [
      ["service.list", scope.env.id],
      ["release.list", serviceId],
    ],
  );
  const invalid =
    portError(draft.port) !== undefined ||
    replicasError(draft.replicas) !== undefined ||
    secondsError(draft.timeoutSeconds) !== undefined;
  const update = updateFor(draft, service);
  const changed = Object.keys(update).length > 0;
  const onChange = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <Tabs
        value={tab}
        onValueChange={(v) => {
          const next = choiceOf(TAB_KEYS, v);
          if (next !== undefined) setTab(next);
        }}
      >
        <DrawerContent
          icon={<IconBrandDocker size={20} stroke={1.8} className="text-text-2" />}
          title={service.name}
          sub={`Docker image · ${scope.project.name} / ${scope.env.name}`}
          tabs={
            <TabsList aria-label="Service settings">
              <TabsTrigger value="source">Source</TabsTrigger>
              <TabsTrigger value="networking" pending={networkingPending(domains.data ?? [])}>
                Networking
              </TabsTrigger>
              <TabsTrigger value="scale">Scale</TabsTrigger>
              <TabsTrigger value="deploy">Deploy</TabsTrigger>
              <TabsTrigger value="variables">Variables</TabsTrigger>
            </TabsList>
          }
          footer={
            <>
              <Button tone="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <RoleAction allowed={canEdit} need="deployer">
                <Button
                  tone="primary"
                  disabled={invalid || !changed}
                  onClick={async () => {
                    setRefusal(undefined);
                    try {
                      await save({
                        serviceId,
                        ...update,
                        idempotencyKey: globalThis.crypto.randomUUID(),
                      });
                      await queryClient.invalidateQueries({
                        queryKey: ["service.list", scope.env.id],
                      });
                      onOpenChange(false);
                    } catch (error) {
                      setRefusal(toUiError(error));
                    }
                  }}
                >
                  Save
                </Button>
              </RoleAction>
            </>
          }
        >
          {refusal && <ErrorNotice error={refusal} />}
          {changed && (
            // service.update records the settings; the running release keeps its replicas until the next deploy (FR-022).
            <p className="text-small text-text-muted">Saved changes apply at the next deploy.</p>
          )}
          <TabsContent value="source">
            <SourceTab serviceId={serviceId} canDeploy={canEdit} />
          </TabsContent>
          <TabsContent value="networking">
            <NetworkingTab
              draft={draft}
              onChange={onChange}
              domains={domains.data ?? []}
              projectSlug={scope.project.slug}
              envName={scope.env.name}
              serviceName={service.name}
            />
          </TabsContent>
          <TabsContent value="scale">
            <ScaleTab draft={draft} onChange={onChange} />
          </TabsContent>
          <TabsContent value="deploy">
            <DeployTab draft={draft} onChange={onChange} />
          </TabsContent>
          <TabsContent value="variables">
            <ServiceVariables scope={scope} />
          </TabsContent>
        </DrawerContent>
      </Tabs>
    </Drawer>
  );
}
