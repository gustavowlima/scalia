# Feature Specification: Ponte do par no VM (bridge.apply)

**Feature Branch**: `feat/foundation-mvp` (no branch created)

**Created**: 2026-11-28

**Status**: Approved

**Input**: User description: "Enviar bridge.apply ao VM antes de subir uma réplica, para que a ponte do par (projeto + ambiente) exista. Hoje a API calcula o nome da ponte (pairBridgeName) e o agente sabe aplicá-la (planBridge), mas nenhuma das duas partes envia a operação. Sem isso, uma réplica com todos os valores pode ser recusada pelo agente ao subir."

## User Scenarios & Testing _(mandatory)_

### User Story 1 - A réplica sobe na própria ponte (Priority: P1)

Quando um deploy coloca uma réplica num VM, a plataforma garante que a ponte do par desse serviço exista naquele VM antes de instalar a unidade da réplica. A ponte recebe o gateway do par e o MTU do overlay.

**Why this priority**: sem a ponte, a réplica não tem rede e não sobe, mesmo com todos os valores gravados (spec 003).

**Independent Test**: publicar um serviço com valores completos num VM de teste; confirmar que a operação `bridge.apply` chega ao agente antes de `quadlet.apply`, com o nome, o endereço e o MTU esperados.

**Acceptance Scenarios**:

1. **Given** uma réplica colocada num VM onde a ponte do par ainda não existe, **When** o deploy envia a réplica, **Then** o agente recebe `bridge.apply` com o nome `pairBridgeName(envId)`, o endereço `<gateway>/27` e o MTU 1420, antes de `quadlet.apply`.
2. **Given** a ponte já aplicada no VM, **When** outra réplica do mesmo par é colocada no VM, **Then** `bridge.apply` é enviado de novo e o agente responde sucesso, sem recriar a ponte.
3. **Given** o agente recusa `bridge.apply`, **When** o deploy segue, **Then** a réplica não é instalada, e a causa diz qual ponte o agente recusou.

---

### Edge Cases

- Ambiente sem alocação de sub-rede: a réplica já é recusada antes (regra existente em `replica-start.ts`); nenhuma ponte é enviada.
- Falha de rede ao enviar `bridge.apply`: a réplica não é instalada, e o deploy pode ser repetido (a operação é idempotente).
- Dois ambientes com o mesmo prefixo de 8 hex no mesmo VM: não tratado nesta feature (ver "Fora de escopo").

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: When a replica is placed on a VM, the system MUST send `bridge.apply` for the bridge of the service's (project, environment) pair to that VM, before it sends `quadlet.apply` for the replica.
- **FR-002**: The system MUST set the bridge's address to the pair's gateway, which is the host `.1` of the pair subnet with the subnet's prefix (for example `10.96.0.1/27` for the subnet `10.96.0.0/27`).
- **FR-003**: The system MUST set the bridge's MTU to 1420, the MTU of the WireGuard overlay (`MTU = 1420` in `apps/api/src/network/wireguard.ts`).
- **FR-004**: When the agent refuses `bridge.apply`, the system MUST refuse the replica before `quadlet.apply`, and the cause MUST name the bridge and the agent's reason.
- **FR-005**: The system MUST send `bridge.apply` on every replica placement, because the agent treats an existing bridge as success (the operation is idempotent).
- **FR-006**: The bridge name MUST be the one `pairBridgeName(envId)` returns, the same name the replica unit uses as its network (spec 003, FR-003).

### Key Entities

- **Bridge (of a pair)**: the bridge interface of a (project, environment) pair on one VM. Name, gateway address and MTU are derived from the environment and the pair subnet; nothing is stored.

## Interfaces

| Kind | Name | Frame (UI) / behavior summary | States or errors to cover | Breaking? |
|---|---|---|---|---|
| behavior | replica placement (`createReplica`, `deploy/replica-start.ts`) | sends `bridge.apply` before `quadlet.apply` | agent refusal, transport failure, already applied | no: a new operation before an existing one |
| agent operation | `bridge.apply` (`packages/contracts/src/agent-operations.ts`) | already in the contract and the agent (`planBridge`); the panel starts sending it | refused by the agent, already exists | no |

No screen and no public endpoint change.

## Business Rules

```mermaid
flowchart TD
  A[Replica placed on a VM] --> B{Pair subnet allocated? existing rule}
  B -- no --> R0[Refuse: no subnet allocation, nothing sent]
  B -- yes --> C[Send bridge.apply: name, gateway/27, MTU 1420, FR-001 to FR-003]
  C --> D{Agent accepts? FR-004}
  D -- no --> R1[Refuse: name the bridge and the agent's cause, no unit sent]
  D -- yes --> E[Send quadlet.apply then replica.start, existing path]
```

## Out of Scope

- **Collision of bridge names** on one VM (two environments with the same 8-hex prefix). The probability is about 1 in 2^32 per pair of environments on a VM; detecting it needs the environment of each loaded replica, which the replica rows do not carry. Recorded as debt.
- **Removal** of a pair's bridge when its last replica stops (no `bridge.remove` operation).
- **MTU per VM**: one constant (1420) for every bridge.
- **Real-VM validation**: needs a VM with the agent running; the tests here use the agent fake.

## Assumptions

- The agent already applies `bridge.apply` (`apps/agent/src/exec/nftables.ts`, `planBridge`) and accepts the contract's fields (`name`, `address`, `mtu`).
- The pair subnet comes from `pairSubnet` (spec 003 and `network/ipam.ts`), so the gateway is `.1` of it, as the ipam comment states.
- One bridge per pair: a bridge serves every replica of its pair on that VM.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: 100% of replica placements send `bridge.apply` before `quadlet.apply`, with the expected name, address and MTU (pre-release: automated test with the agent fake).
- **SC-002**: 100% of agent refusals of `bridge.apply` stop the replica before `quadlet.apply` (pre-release: automated test).
- **SC-003**: A replica placed in a pair whose bridge already exists is placed without error (pre-release: automated test).
- **SC-004**: A replica of a complete service starts on a real VM after its bridge is created (post-release: manual check on a VM with the agent).
