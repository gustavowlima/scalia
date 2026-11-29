import { createFileRoute } from "@tanstack/react-router";
import { TokensScreen } from "@/features/settings/tokens-screen";

export const Route = createFileRoute("/_app/settings/tokens")({ component: TokensScreen });
