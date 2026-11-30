import type { DeployStartRequest } from "@scalia/contracts";
import type * as React from "react";
import { useState } from "react";
import { DeployImageForm } from "@/features/services/deploy-view";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcMutation } from "@/rpc/query";

// The deploy-by-digest control: the form plus the one call that starts a deploy. A retried submit carries the
// same key only within this attempt (DuplicateRequest is a success for the panel, rpcMutation handles it).
export function DeployImageControl({
  serviceId,
  canDeploy,
  tone,
  cancel,
  onAccepted,
}: {
  cancel?: React.ReactNode;
  serviceId: string;
  canDeploy: boolean;
  tone?: "primary" | "secondary" | undefined;
  onAccepted?: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<UiError | undefined>(undefined);
  const start = rpcMutation(
    (panel: Panel, input: DeployStartRequest) => panel["deploy.start"](input),
    [
      ["operation.list", serviceId],
      ["release.list", serviceId],
    ],
  );
  return (
    <DeployImageForm
      canDeploy={canDeploy}
      tone={tone}
      cancel={cancel}
      pending={pending}
      refusal={refusal}
      onSubmit={async (imageDigest, repository) => {
        setPending(true);
        setRefusal(undefined);
        try {
          await start({
            serviceId,
            imageDigest,
            repository,
            idempotencyKey: globalThis.crypto.randomUUID(),
          });
          onAccepted?.();
        } catch (error) {
          setRefusal(toUiError(error));
        } finally {
          setPending(false);
        }
      }}
    />
  );
}
