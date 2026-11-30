import { useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { useState } from "react";
import {
  Badge,
  Button,
  Callout,
  ErrorNotice,
  GroupLabel,
  RowGroup,
  SettingRow,
} from "@/components";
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
          <Row title="Name" hint="Shown in the menu and in emails.">
            {org.data ? <Badge>{org.data.name}</Badge> : <NotSet>…</NotSet>}
          </Row>
          <Row title="Base domain" hint="Every service gets a subdomain under it.">
            <NotSet>Not set</NotSet>
          </Row>
          <Row title="Time zone" hint="Used in activity, logs and backup times.">
            <NotSet>Not set</NotSet>
          </Row>
        </RowGroup>
        <GroupLabel>Notifications</GroupLabel>
        <RowGroup>
          <Row
            title="E-mail notifications"
            hint="Monitors going down, servers without contact, failed backups and certificates."
          >
            <NotSet>Not set</NotSet>
          </Row>
        </RowGroup>
        <Callout tone="info">
          The panel has no setting for these yet. Nothing to change here: they are set once the
          settings procedures ship.
        </Callout>
        <GroupLabel>Panel</GroupLabel>
        <RowGroup>
          <Row
            title={`Version ${PANEL_VERSION}`}
            hint={check?.ok ? "The panel answered." : "The version this page was built with."}
          >
            <Button tone="secondary" size="xs" disabled={checking} onClick={() => void verifyNow()}>
              {checking ? "Checking…" : "Check now"}
            </Button>
          </Row>
        </RowGroup>
        {check?.error && <ErrorNotice error={check.error} />}
      </div>
    </SettingsShell>
  );
}

// A SettingRow inside a RowGroup (Hr8iJ__xT7): name and one sentence on the left, the value or action on the right.
function Row({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div className="px-4 py-2.5">
      <SettingRow layout="side" title={title} hint={hint}>
        {children}
      </SettingRow>
    </div>
  );
}

// A value the panel cannot give yet: muted, so it does not read as a real value.
function NotSet({ children }: { children: React.ReactNode }) {
  return <span className="shrink-0 text-body text-text-muted">{children}</span>;
}

const panelDown: UiError = {
  tag: "Unavailable",
  cause: "The panel did not answer.",
  fix: "Your apps keep running. Try again in a moment.",
};
