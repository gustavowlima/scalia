import { createFileRoute } from "@tanstack/react-router";
import { GeneralScreen } from "@/features/settings/general-screen";

export const Route = createFileRoute("/_app/settings/")({ component: GeneralScreen });
