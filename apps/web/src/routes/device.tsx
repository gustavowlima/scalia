import { useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { getAccount } from "@/features/account/account-api";
import { DeviceScreen } from "@/features/device/device-screen";
import { getSession, sessionRedirect } from "@/lib/session";

// Approve a CLI sign-in (S02, FR-020). Signed-in people only, with the second factor (FR-001, FR-002).
export const Route = createFileRoute("/device")({
  // user_code is optional: the sign-in page links here without one; the CLI's link carries it.
  validateSearch: (search: Record<string, unknown>): { user_code?: string } =>
    typeof search.user_code === "string" ? { user_code: search.user_code } : {},
  beforeLoad: async ({ location }) => {
    const target = sessionRedirect(await getSession(), location.href);
    if (target) throw redirect(target);
  },
  component: DeviceRoute,
});

function DeviceRoute() {
  const { user_code } = Route.useSearch();
  const account = useQuery({
    queryKey: ["account"],
    queryFn: getAccount,
    staleTime: 60_000,
    retry: false,
  });
  return <DeviceScreen userCode={user_code} name={account.data?.name} />;
}
