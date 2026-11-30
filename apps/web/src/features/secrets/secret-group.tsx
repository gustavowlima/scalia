import type { SecretMeta } from "@scalia/contracts";
import { Button, GroupLabel, ListRow, RoleAction, RowGroup } from "@/components";

// One scope's secrets (S11, FR-025, FR-045): name, version and who may write. The value is never on this screen;
// the panel sends metadata only.
export function SecretGroup({
  label,
  secrets,
  canWrite,
  onNewVersion,
}: {
  label: string;
  secrets: ReadonlyArray<typeof SecretMeta.Type>;
  canWrite: boolean;
  onNewVersion: (secret: typeof SecretMeta.Type) => void;
}) {
  return (
    <>
      <GroupLabel>{label}</GroupLabel>
      {/* An empty group is its label only: an empty card draws as a stray line under it. */}
      {secrets.length > 0 && (
        <RowGroup>
          {secrets.map((s) => (
            <ListRow
              key={`${s.scopeType}:${s.name}`}
              title={<span className="font-mono text-small">{s.name}</span>}
              desc={`Version ${s.version}`}
              trailing={
                <RoleAction allowed={canWrite} need="admin">
                  <Button tone="secondary" size="xs" onClick={() => onNewVersion(s)}>
                    New version
                  </Button>
                </RoleAction>
              }
            />
          ))}
        </RowGroup>
      )}
    </>
  );
}
