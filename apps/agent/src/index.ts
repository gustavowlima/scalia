// The agent's library surface for other packages. The two process entries are src/main.ts (agent-net) and
// src/exec-main.ts (agent-exec); importing this file starts nothing.
export {
  AgentHostLayer,
  type HostServices,
  handleLine,
  hostRuntime,
  onHost,
  runOperation,
} from "@/exec/agent-exec";
export { serveExecSocket } from "@/exec/exec-socket";
export { listReplicas } from "@/exec/replicas";
export { type AgentConfig, type AgentDeps, liveDeps, loadConfig, runAgent } from "@/main";
export { addressSetStore, resolve, serveDns } from "@/net/dns";
export { type ExecLinkError, type ExecLinkService, makeExecLink } from "@/net/exec-link";
export { makeSyncHandlers } from "@/net/handlers";
export { loadLinkTls, mtlsWebSocket } from "@/net/identity";
export { bootRecovery, sealedSecretsOver } from "@/reconcile/boot";
export { ExecutorError, execExecutor } from "@/reconcile/executor";
