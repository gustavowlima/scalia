import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Callout, ErrorNotice, GroupLabel, KeyValue, RowGroup } from "@/components";
import { SettingsShell } from "@/features/settings/settings-nav";
import { checkHealth } from "@/lib/auth-http";
import { useOrgId } from "@/lib/scope";
import { PANEL_VERSION } from "@/lib/version";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcQuery } from "@/rpc/query";

// Settings · General (Hr8iJ__xT7), FR-061. The organization name comes from org.get. The base domain, the time zone and
// the e-mail notifications have no procedure in the panel yet, so they say so instead of showing a value. "Check now"
// asks the panel for its health (the version shown is the one this page was built with).
export function GeneralScreen() {
  const orgId = useOrgId();
  const org = useQuery({
    ...rpcQuery(["org.get", orgId], (panel: Panel) => panel["org.get"]({ orgId: orgId ?? "" })),
    enabled: orgId !== undefined,
    retry: false,
  });
  const [check, setCheck] = useState<{ ok: boolean; error?: UiError } | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const verifyNow = async () => {
    setChecking(true);
    try {
      setCheck((await checkHealth()) ? { ok: true } : { ok: false, error: panelDown });
    } finally {
      setChecking(false);
    }
  };
  return (
    <SettingsShell current="general" title="General">
      <div className="flex w-full flex-col gap-2.5 pb-[22px]">
        {org.isError && <ErrorNotice error={toUiError(org.error)} />}
        <GroupLabel>Organization</GroupLabel>
        <RowGroup>
          <KeyValue label="Name">{org.data?.name ?? "…"}</KeyValue>
          <KeyValue label="Base domain">Not set</KeyValue>
          <KeyValue label="Time zone">Not set</KeyValue>
          <KeyValue label="E-mail notifications">Not set</KeyValue>
        </RowGroup>
        <Callout tone="info">
          The panel has no setting for these yet. Nothing to change here: they are set once the
          settings procedures ship.
        </Callout>
        <GroupLabel>Panel</GroupLabel>
        <RowGroup>
          <KeyValue label="Version">{PANEL_VERSION}</KeyValue>
        </RowGroup>
        <div className="flex items-center gap-3">
          <Button tone="secondary" size="sm" disabled={checking} onClick={() => void verifyNow()}>
            {checking ? "Checking…" : "Check now"}
          </Button>
          {check?.ok && <span className="text-small text-text-muted">The panel answered.</span>}
        </div>
        {check?.error && <ErrorNotice error={check.error} />}
      </div>
    </SettingsShell>
  );
}

const panelDown: UiError = {
  tag: "Unavailable",
  cause: "The panel did not answer.",
  fix: "Your apps keep running. Try again in a moment.",
};
