import type { DeviceVerification } from "@scalia/contracts";
import { IconCheck } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { useState } from "react";
import { Button, Callout, ErrorNotice } from "@/components";
import {
  checkDeviceCode,
  type DeviceStatus,
  decideDevice,
  MISSING_CODE,
  NO_ORGANIZATION,
} from "@/features/device/device-api";
import type { Refusal } from "@/lib/auth-http";
import { refusalText } from "@/lib/refusal";
import { useSession } from "@/lib/scope";

// S02 Approve CLI sign-in (wO8evkPsg9, l8AkXtfuOC). Opened from the link the CLI prints, with the code in the URL.
export function DeviceScreen({
  userCode,
  name,
}: {
  userCode?: string | undefined;
  name?: string | undefined;
}) {
  const session = useSession();
  const [done, setDone] = useState<"approved" | "denied" | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Refusal | undefined>(undefined);
  const code = userCode?.trim() ?? "";

  // Checking the code claims it for this session, so the answer is kept for the screen's life: no refetch on focus.
  const check = useQuery({
    queryKey: ["device.check", code],
    queryFn: (): Promise<DeviceStatus> => checkDeviceCode(code),
    enabled: code !== "" && session !== undefined,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  const status = check.data;

  if (code === "") {
    return (
      <Shell title="Approve sign-in from the CLI">
        <Refused refusal={MISSING_CODE} />
      </Shell>
    );
  }
  if (done === "approved") {
    return (
      <Shell title="CLI connected">
        <Connected name={name} />
      </Shell>
    );
  }
  if (done === "denied") {
    return (
      <Shell title="Sign-in denied">
        <p className="text-body text-text-muted">
          The CLI was not signed in. You can close this tab.
        </p>
      </Shell>
    );
  }
  if (status === undefined) {
    return (
      <Shell title="Approve sign-in from the CLI">
        <p className="text-body text-text-muted">Checking the code…</p>
      </Shell>
    );
  }
  if (status.kind === "refused") {
    return (
      <Shell title="Approve sign-in from the CLI">
        <Refused refusal={status.refusal} />
      </Shell>
    );
  }
  if (status.request?.organizationAccess === false) {
    return (
      <Shell title="Approve sign-in from the CLI">
        <Refused refusal={NO_ORGANIZATION} />
      </Shell>
    );
  }
  const decide = async (decision: "approve" | "deny") => {
    setBusy(true);
    setFailure(undefined);
    const refusal = await decideDevice(code, decision);
    setBusy(false);
    if (refusal) setFailure(refusal);
    else setDone(decision === "approve" ? "approved" : "denied");
  };
  return (
    <Shell title="Approve sign-in from the CLI">
      <DeviceApproval
        code={code}
        request={status.request}
        busy={busy}
        failure={failure}
        onApprove={() => decide("approve")}
        onDeny={() => decide("deny")}
      />
    </Shell>
  );
}

// The code the CLI printed, for the person to compare before approving.
export function DeviceApproval({
  code,
  request,
  busy,
  failure,
  onApprove,
  onDeny,
}: {
  code: string;
  request?: DeviceVerification | undefined;
  busy: boolean;
  failure?: Refusal | undefined;
  onApprove: () => void;
  onDeny: () => void;
}) {
  return (
    <>
      <p className="text-small text-text-muted">
        Check that this code matches the one in your terminal before you approve.
      </p>
      <div className="my-4 rounded-field bg-code px-4 py-5 text-center font-mono text-[26px] tracking-[0.2em] text-text">
        {code}
      </div>
      <RequestDetails request={request} />
      {failure && <ErrorNotice error={{ tag: "Device", ...failure }} />}
      <div className="mt-4 flex justify-end gap-2">
        <Button tone="secondary" size="sm" disabled={busy} onClick={onDeny}>
          Deny
        </Button>
        <Button tone="primary" size="sm" disabled={busy} onClick={onApprove}>
          {busy ? "Approving…" : "Approve"}
        </Button>
      </div>
    </>
  );
}

// The name the CLI sent and when it asked, in UTC to the minute (the convention of the other screens).
export function RequestDetails({ request }: { request?: DeviceVerification | undefined }) {
  if (request === undefined) return null;
  const when =
    request.requestedAt === null
      ? "Requested time not recorded"
      : `Requested ${new Date(request.requestedAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return (
    <dl className="mb-4 divide-y divide-border text-small">
      <div className="flex items-center justify-between gap-4 py-3">
        <dt className="text-text-muted">Device</dt>
        <dd className="text-right text-text-2">
          {request.deviceName ?? "The CLI sent no device name"}
        </dd>
      </div>
      <div className="flex items-center justify-between gap-4 py-3">
        <dt className="text-text-muted">Request</dt>
        <dd className="text-right text-text-2">{when}</dd>
      </div>
    </dl>
  );
}

function Refused({ refusal }: { refusal: Refusal }) {
  return <Callout tone="warning">{refusalText(refusal)}</Callout>;
}

export function Connected({ name }: { name?: string | undefined }) {
  return (
    <div className="flex flex-col items-center gap-2 py-4 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-success-soft text-success">
        <IconCheck size={22} stroke={2} />
      </span>
      <p className="text-body text-text-2">
        {name ? `Your terminal is signed in as ${name}.` : "Your terminal is signed in."}
      </p>
      <p className="text-small text-text-muted">You can close this tab.</p>
    </div>
  );
}

// The card on the plain ground the frame draws: this page has no app shell.
function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-frame p-6 text-text">
      <section className="w-full max-w-[440px] rounded-panel border border-border bg-card p-8">
        <h1 className="mb-1 text-title font-semibold">{title}</h1>
        {children}
      </section>
    </main>
  );
}
