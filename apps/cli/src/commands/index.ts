import { audit, member, org, token } from "@/commands/access";
import { db, restore, storage } from "@/commands/data";
import { deploy, env, project, releases, rollback, service, status } from "@/commands/deploy";
import { domain } from "@/commands/domain";
import { initCommand } from "@/commands/init";
import { logs, metrics } from "@/commands/observe";
import { secret } from "@/commands/secret";
import { vm } from "@/commands/vm";

// Every Phase 1 command group. main.ts adds the login/logout/whoami stubs and tests use this same list.
export const platCommands = [
  project,
  env,
  service,
  deploy,
  rollback,
  releases,
  status,
  logs,
  metrics,
  secret,
  storage,
  db,
  restore,
  vm,
  domain,
  initCommand,
  member,
  token,
  audit,
  org,
] as const;
