import { createFileRoute } from "@tanstack/react-router";
import { ServersScreen } from "@/features/servers/servers-screen";

export const Route = createFileRoute("/_app/servers/")({ component: ServersScreen });
