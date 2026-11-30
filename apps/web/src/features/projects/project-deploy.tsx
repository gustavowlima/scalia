import type { DeployStartRequest, Service } from "@scalia/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTrigger,
  Field,
  RoleAction,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components";
import { DeployImageForm } from "@/features/services/deploy-view";
import { routes } from "@/lib/routes";
import { call } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { queryClient } from "@/rpc/query";

export type StartDeploy = (input: Omit<DeployStartRequest, "idempotencyKey">) => Promise<unknown>;

const startDeploy: StartDeploy = async (input) => {
  await call((panel) =>
    panel["deploy.start"]({ ...input, idempotencyKey: globalThis.crypto.randomUUID() }),
  );
  await Promise.all(
    ["operation.list", "release.list"].map((key) =>
      queryClient.invalidateQueries({ queryKey: [key, input.serviceId] }),
    ),
  );
};

// S05 header "Deploy" (voQ3RaajeS, specs/web-closing FR-004): pick a service of the environment the header shows, then
// the same deploy-by-digest form as the service page. On success the screen opens the service, which follows the phases.
export function ProjectDeploy({
  projectSlug,
  env,
  services,
  canDeploy,
  start = startDeploy,
}: {
  projectSlug: string;
  env: string;
  services: ReadonlyArray<typeof Service.Type>;
  canDeploy: boolean;
  start?: StartDeploy;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<UiError | undefined>(undefined);
  const service = services.find((s) => s.id === chosen) ?? services[0];
  const trigger = (
    <Button tone="primary" size="sm">
      Deploy
    </Button>
  );
  if (!canDeploy) {
    return (
      <RoleAction allowed={false} need="deployer">
        {trigger}
      </RoleAction>
    );
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        title={`Deploy to ${env}`}
        description="Publish an image by digest to one service. The release that serves now stays up until the new one is healthy."
        className="w-[440px]"
      >
        {service === undefined ? (
          <div className="flex flex-col gap-3 pt-2">
            <p className="text-body text-text-muted">{env} has no service yet.</p>
            <Button asChild tone="secondary" size="sm" className="self-start">
              <Link {...routes.newService({ project: projectSlug, env })}>New service</Link>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-4 pt-2">
            <Field id="deploy-service" label="Service">
              <Select
                value={service.id}
                onValueChange={(v) => {
                  setChosen(v);
                  setRefusal(undefined);
                }}
              >
                <SelectTrigger id="deploy-service" aria-label="Service">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {services.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <DeployImageForm
              canDeploy
              cancel={
                <DialogClose asChild>
                  <Button tone="ghost" size="sm">
                    Cancel
                  </Button>
                </DialogClose>
              }
              pending={pending}
              refusal={refusal}
              onSubmit={async (imageDigest, repository) => {
                setPending(true);
                setRefusal(undefined);
                try {
                  await start({ serviceId: service.id, imageDigest, repository });
                  setOpen(false);
                  await navigate(
                    routes.service({ project: projectSlug, env, service: service.name }),
                  );
                } catch (error) {
                  setRefusal(toUiError(error));
                } finally {
                  setPending(false);
                }
              }}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
