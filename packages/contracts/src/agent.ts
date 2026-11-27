import { RpcGroup } from "effect/rpc";

// Agent-to-panel contract over mTLS; the agent always initiates the connection (ADR-007).
// The panel never sends commands: only desired state and operations from the closed list.
export const AGENT_RPC_VERSION = "v1" as const;

export const AgentRpc = RpcGroup.make();
