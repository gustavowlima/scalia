import type { Project, SecretSetRequest } from "@scalia/contracts";
import { IconLock } from "@tabler/icons-react";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  AppShell,
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  ErrorNotice,
  RoleAction,
} from "@/components";
import { ProjectTabs } from "@/features/projects/project-tabs";
import { SecretForm, type SecretScope } from "@/features/secrets/secret-form";
import { SecretGroup } from "@/features/secrets/secret-group";
import { useProjectServices } from "@/lib/project-services";
import { roleAtLeast, useMyRole } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

// S11 Secrets (xeCif_oXRw), project level: the organization's, the project's, and each service's secrets (FR-025, D-4).
// Metadata only (FR-045): the list never holds a value. Listing needs deployer, writing needs admin (FR-045).
export function SecretsScreen({ orgId, project }: { orgId: string; project: typeof Project.Type }) {
  const canWrite = roleAtLeast(useMyRole(orgId, project.id), "admin");
  // null: dialog closed. `fixed`: a new version of that secret; absent: a new secret.
  const [editing, setEditing] = useState<{
    readonly fixed?: {
      readonly name: string;
      readonly scopeType: SecretScope;
      readonly serviceId?: string;
    };
  } | null>(null);

  const projectSecrets = useQuery({
    ...rpcQuery(["secret.list", "project", project.id], (panel: Panel) =>
      panel["secret.list"]({ scopeType: "project", scopeId: project.id }),
    ),
    retry: false,
  });
  const orgSecrets = useQuery({
    ...rpcQuery(["secret.list", "org", orgId], (panel: Panel) =>
      panel["secret.list"]({ scopeType: "org", scopeId: orgId }),
    ),
    retry: false,
  });
  const services = useProjectServices(project.id);
  const serviceSecrets = useQueries({
    queries: services.map((service) => ({
      ...rpcQuery(["secret.list", "service", service.id], (panel: Panel) =>
        panel["secret.list"]({ scopeType: "service", scopeId: service.id }),
      ),
      retry: false,
    })),
  });
  const serviceGroups = services
    .map((service, i) => ({ service, secrets: serviceSecrets[i]?.data ?? [] }))
    .filter((group) => group.secrets.length > 0);

  const set = useMutation({
    mutationFn: rpcMutation(
      (panel: Panel, input: SecretSetRequest) => panel["secret.set"](input),
      [["secret.list"]],
    ),
  });

  const newSecret = (
    <RoleAction allowed={canWrite} need="admin">
      <Button tone="primary" size="sm" onClick={() => setEditing({})}>
        New secret
      </Button>
    </RoleAction>
  );
  const projectList = projectSecrets.data ?? [];
  const orgList = orgSecrets.data ?? [];
  const serviceCount = serviceGroups.reduce((n, g) => n + g.secrets.length, 0);
  const nothing =
    projectSecrets.isSuccess &&
    orgSecrets.isSuccess &&
    projectList.length + orgList.length + serviceCount === 0;

  return (
    // With nothing stored the empty state holds the one primary action, so the header does not repeat it.
    <AppShell
      current="projects"
      crumbs="Projects"
      title={project.name}
      actions={nothing ? undefined : newSecret}
    >
      <ProjectTabs slug={project.slug} section="secrets" />
      <div className="flex w-full flex-col gap-2.5 pt-3 pb-[22px]">
        <p className="px-1 text-small text-text-muted">
          Values are never shown again after you save them. Services read them at start.
        </p>
        {(projectSecrets.isError || orgSecrets.isError) && (
          <ErrorNotice error={toUiError(projectSecrets.error ?? orgSecrets.error)} />
        )}
        {projectSecrets.isSuccess && (
          <SecretGroup
            label={`Project · ${projectList.length}`}
            secrets={projectList}
            canWrite={canWrite}
            onNewVersion={(s) => setEditing({ fixed: { name: s.name, scopeType: "project" } })}
          />
        )}
        {orgList.length > 0 && (
          <SecretGroup
            label={`Organization · ${orgList.length} · shared with every project`}
            secrets={orgList}
            canWrite={canWrite}
            onNewVersion={(s) => setEditing({ fixed: { name: s.name, scopeType: "org" } })}
          />
        )}
        {serviceGroups.map(({ service, secrets }) => (
          <SecretGroup
            key={service.id}
            label={`Service · ${service.name} · ${service.env} · ${secrets.length}`}
            secrets={secrets}
            canWrite={canWrite}
            onNewVersion={(s) =>
              setEditing({
                fixed: { name: s.name, scopeType: "service", serviceId: service.id },
              })
            }
          />
        ))}
        {nothing && (
          <EmptyState
            icon={<IconLock size={20} stroke={1.8} />}
            title="No secrets yet"
            hint="Store a value once and services read it at start. Add the first one to this project."
            action={newSecret}
          />
        )}
      </div>
      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) {
            set.reset();
            setEditing(null);
          }
        }}
      >
        <DialogContent
          title={editing?.fixed ? `New version of ${editing.fixed.name}` : "New secret"}
          description="The new value takes effect when services next start."
        >
          <SecretForm
            pending={set.isPending}
            fixed={editing?.fixed}
            services={services.map((s) => ({ id: s.id, label: `${s.name} · ${s.env}` }))}
            error={set.error ? toUiError(set.error) : undefined}
            onSubmit={(input) =>
              set.mutate(
                {
                  scopeType: input.scopeType,
                  // A service secret is scoped to its service; the form refuses to submit without one.
                  scopeId:
                    input.scopeType === "org"
                      ? orgId
                      : input.scopeType === "service"
                        ? (input.serviceId ?? "")
                        : project.id,
                  name: input.name,
                  value: input.value,
                  idempotencyKey: crypto.randomUUID(),
                },
                { onSuccess: () => setEditing(null) },
              )
            }
          />
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
