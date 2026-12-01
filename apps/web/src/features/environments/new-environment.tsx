import { IconPlus } from "@tabler/icons-react";
import { useState } from "react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTrigger,
  Field,
  Input,
  RoleAction,
} from "@/components";
import { refusalText } from "@/lib/refusal";

import { roleAtLeast, useMyRole, useOrgId } from "@/lib/scope";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcMutation } from "@/rpc/query";

const createEnvironment = rpcMutation(
  (panel, input: { projectId: string; name: string; idempotencyKey: string }) =>
    panel["env.create"]({
      projectId: input.projectId,
      name: input.name,
      kind: "standard",
      idempotencyKey: input.idempotencyKey,
    }),
);

// FR-040: creating an environment needs admin+. Below that the button stays, disabled, with the role it needs.
export function NewEnvironment({ projectId }: { projectId: string }) {
  const canCreate = roleAtLeast(useMyRole(useOrgId(), projectId), "admin");
  if (!canCreate) {
    return (
      <RoleAction allowed={false} need="admin">
        <Button tone="primary" size="sm">
          <IconPlus />
          New environment
        </Button>
      </RoleAction>
    );
  }
  return <CreateEnvironment projectId={projectId} />;
}

export function CreateEnvironment({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<UiError | undefined>(undefined);
  const submit = async () => {
    setPending(true);
    setError(undefined);
    try {
      await createEnvironment({
        projectId,
        name: name.trim(),
        idempotencyKey: crypto.randomUUID(),
      });
      setOpen(false);
      setName("");
    } catch (e) {
      setError(toUiError(e));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button tone="primary" size="sm">
          <IconPlus />
          New environment
        </Button>
      </DialogTrigger>
      <DialogContent
        title="New environment"
        description="An environment keeps its own services and deploys. Previews come in a later phase."
        actions={
          <>
            <DialogClose asChild>
              <Button tone="secondary" size="sm">
                Cancel
              </Button>
            </DialogClose>
            <Button
              tone="primary"
              size="sm"
              disabled={name.trim() === "" || pending}
              onClick={() => void submit()}
            >
              {pending ? "Creating…" : "Create"}
            </Button>
          </>
        }
      >
        <Field
          id="environment-name"
          label="Name"
          hint={error === undefined ? "For example staging." : undefined}
          error={error === undefined ? undefined : refusalText(error)}
        >
          <Input
            id="environment-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={error === undefined ? undefined : true}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}
