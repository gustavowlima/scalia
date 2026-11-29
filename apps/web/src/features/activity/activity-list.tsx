import { GroupLabel, ListRow, RowGroup, Status } from "@/components";
import type { ActivityEvent } from "@/features/activity/activity-filters";

const clock = (at: string) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// The trail, grouped by day. A denied event is the one coloured row (DESIGN.md quiet colour rule).
export function ActivityList({
  groups,
}: {
  groups: ReadonlyArray<{ readonly label: string; readonly events: ReadonlyArray<ActivityEvent> }>;
}) {
  return (
    <div className="flex w-full flex-col gap-2.5">
      {groups.map((g) => (
        <section key={g.label} className="flex flex-col gap-2">
          <GroupLabel>{g.label}</GroupLabel>
          <RowGroup>
            {g.events.map((e) => (
              <ListRow
                key={e.id || `${e.at}|${e.actor}|${e.action}|${e.target}`}
                title={<span className="font-mono text-small">{e.action}</span>}
                desc={`${e.actor} on ${e.target || "the organization"} · ${clock(e.at)}`}
                trailing={
                  <Status tone={e.outcome === "denied" ? "danger" : "muted"}>{e.outcome}</Status>
                }
              />
            ))}
          </RowGroup>
        </section>
      ))}
    </div>
  );
}
