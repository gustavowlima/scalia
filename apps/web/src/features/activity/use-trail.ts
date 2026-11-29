import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ActivityEvent, AuditPageFilters } from "@/features/activity/activity-filters";
import { call } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";

const PAGE = 200;
const NO_EVENTS: ReadonlyArray<ActivityEvent> = [];

// Reads every page of the audit trail that matches `filters`, the panel doing the filtering (audit.page). The cursor is
// followed until the trail ends, so the list and the option lists see all of it. Each page is written to the cache as
// it arrives, so the list fills while the rest loads; `loadingMore` is true until the last page is in.
export const useTrail = (orgId: string, filters: AuditPageFilters) => {
  const queryClient = useQueryClient();
  const queryKey = ["audit.page", orgId, filters] as const;
  const query = useQuery({
    queryKey,
    queryFn: async (): Promise<ReadonlyArray<ActivityEvent>> => {
      let events: ReadonlyArray<ActivityEvent> = [];
      let cursor: string | undefined;
      do {
        const page = await call((panel) =>
          panel["audit.page"]({
            orgId,
            limit: PAGE,
            ...filters,
            ...(cursor === undefined ? {} : { cursor }),
          }),
        );
        events = [...events, ...page.events];
        queryClient.setQueryData(queryKey, events);
        cursor = page.cursor;
      } while (cursor !== undefined);
      return events;
    },
    retry: false,
  });
  const events = query.data ?? NO_EVENTS;
  return {
    events,
    isPending: query.isPending,
    isSuccess: query.isSuccess,
    error: query.isError ? toUiError(query.error) : undefined,
    loadingMore: query.isFetching && query.isSuccess,
  };
};
