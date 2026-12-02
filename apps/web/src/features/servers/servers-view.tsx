import type { Vm } from "@scalia/contracts";
import { IconChevronRight, IconServer2 } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  AppShell,
  Button,
  Callout,
  EmptyState,
  ErrorNotice,
  GroupLabel,
  RoleAction,
  RowGroup,
  SearchField,
  Status,
} from "@/components";
import { effectiveState } from "@/features/servers/detail/server-model";
import {
  type IssuedToken,
  RegisterServerDialog,
  type RegistrationInput,
} from "@/features/servers/registration-dialog";
import { needsAttention, vmStatus } from "@/features/servers/vm-status";
import { routes } from "@/lib/routes";
import type { UiError } from "@/rpc/errors";

export type VmRow = typeof Vm.Type;

// S15 Servers (t0ENjf1uvs). Problems first: a server that does not answer, or runs an old agent, is grouped on top.
// A server's state is the panel's word (Not answering = 60 s without contact); this screen only shows it.
export function ServersView({
  vms,
  error,
  canManage,
  onCreateToken,
}: {
  vms: ReadonlyArray<VmRow> | undefined;
  error?: UiError | undefined;
  canManage: boolean;
  onCreateToken: (input: RegistrationInput) => Promise<IssuedToken | undefined>;
}) {
  const [adding, setAdding] = useState(false);
  // FR-016 (D-6): visible but disabled with the role it needs, when the caller is not owner or admin.
  const addServer = (
    <RoleAction allowed={canManage} need="owner or admin">
      <Button tone="primary" size="sm" onClick={() => setAdding(true)}>
        Add server
      </Button>
    </RoleAction>
  );

  return (
    // With no server the empty state holds the one primary action, so the header does not repeat it.
    <AppShell
      current="servers"
      title="Servers"
      width="wide"
      actions={vms?.length === 0 && !error ? undefined : addServer}
    >
      {error ? (
        error.tag === "Forbidden" ? (
          <Callout tone="warning">
            Servers are visible to owners and admins. Ask one of them for access.
          </Callout>
        ) : (
          <ErrorNotice error={error} />
        )
      ) : vms === undefined ? (
        <p className="px-1 text-body text-text-muted">Loading servers…</p>
      ) : vms.length === 0 ? (
        <EmptyState
          icon={<IconServer2 size={22} stroke={1.8} />}
          title="No servers yet"
          hint="Add a server with a one-time token, then deploy services to it."
          action={addServer}
        />
      ) : (
        <ServerGroups vms={vms} />
      )}
      {adding && (
        <RegisterServerDialog onClose={() => setAdding(false)} onCreateToken={onCreateToken} />
      )}
    </AppShell>
  );
}

function ServerGroups({ vms }: { vms: ReadonlyArray<VmRow> }) {
  // t0ENjf1uvs "Filter servers": by name, in the browser. The summary counts every server.
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const shown = query === "" ? vms : vms.filter((vm) => vm.name.toLowerCase().includes(query));
  const attention = shown.filter((vm) => needsAttention(vm.state));
  const others = shown.filter((vm) => !needsAttention(vm.state));
  const count = (state: string) => vms.filter((vm) => vm.state === state).length;
  return (
    <>
      <section
        aria-label="Server summary"
        className="flex flex-wrap items-center gap-5 px-1 text-small text-text-muted"
      >
        <span>
          <b className="font-semibold text-text">{vms.length}</b>{" "}
          {vms.length === 1 ? "server" : "servers"}
        </span>
        <span>
          <b className="font-semibold text-text">{count("ready")}</b> online
        </span>
        <span>
          <b className="font-semibold text-text">{count("draining")}</b> moving services off
        </span>
        <span>
          <b className="font-semibold text-text">{count("unreachable")}</b> not answering
        </span>
        <SearchField
          label="Filter servers"
          value={filter}
          onChange={setFilter}
          className="ml-auto w-[220px]"
        />
      </section>
      {shown.length === 0 && (
        <p className="px-1 py-6 text-center text-body text-text-muted">
          No server matches "{filter.trim()}".
        </p>
      )}
      {attention.length > 0 && (
        <>
          <GroupLabel>Needs attention · {attention.length}</GroupLabel>
          <ServerRows vms={attention} />
        </>
      )}
      {others.length > 0 && (
        <>
          <GroupLabel>Other servers · {others.length}</GroupLabel>
          <ServerRows vms={others} />
        </>
      )}
    </>
  );
}

function ServerRows({ vms }: { vms: ReadonlyArray<VmRow> }) {
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_160px_180px_16px] items-center gap-4 px-4 text-[11.5px] text-text-dim">
        <span>Server</span>
        <span>Roles</span>
        <span>Status</span>
        <span />
      </div>
      <RowGroup>
        {vms.map((vm) => {
          const status = vmStatus(effectiveState(vm.state, vm.lastSeenAt, Date.now()));
          return (
            <Link
              key={vm.id}
              {...routes.server({ serverId: vm.id })}
              className="grid grid-cols-[minmax(0,1fr)_160px_180px_16px] items-center gap-4 px-4 py-3 text-text no-underline hover:bg-fill-faint"
            >
              <span className="truncate text-body font-semibold">{vm.name}</span>
              <span className="truncate text-small text-text-2">{vm.roles.join(", ")}</span>
              <Status tone={status.tone}>{status.label}</Status>
              <IconChevronRight size={16} stroke={1.8} className="text-text-muted" />
            </Link>
          );
        })}
      </RowGroup>
    </>
  );
}
