# Plano: Ponte do par no VM (bridge.apply)

**Spec**: [spec.md](./spec.md) (Status: Approved, pedido "pode prosseguir" do dono do projeto, em 2026-11-28).

**Nota de processo**: este plano foi escrito depois da implementação, para registro. A ordem prevista pelo `AGENTS.md` (plano antes do código) não foi seguida nesta feature. A implementação é pequena e está coberta pelos testes listados abaixo.

## Abordagem

1. `network/ipam.ts`: `pairGateway(subnet)` devolve o host `.1` da sub-rede do par, com o prefixo da sub-rede (FR-002).
2. `network/pair-bridge.ts`: `PAIR_BRIDGE_MTU = 1420` (FR-003). O nome vem de `pairBridgeName` (FR-006, já existia).
3. `deploy/replica-start.ts`: a busca da sub-rede do par saiu de `allocateAddress` para `pairOn`, que devolve sub-rede, nome da ponte e gateway. `createReplica` envia `bridge.apply` antes de `quadlet.apply` (FR-001), em todo placement (FR-005). Se o agente recusa, a réplica para com a causa nomeando a ponte (FR-004).

Sem mudança no agente: `planBridge` (`apps/agent/src/exec/nftables.ts`) já aplica a operação, e `firstMayExist` trata a ponte existente como sucesso.

## Testes

- `apps/api/test/pair-gateway.test.ts`: gateway de `/27` e recusa de sub-rede sem prefixo (FR-002).
- `apps/api/test/deploy-replicas.test.ts` (com banco):
  - a ordem das operações é `bridge.apply` (nome, `10.96.16.1/27`, MTU 1420), depois `quadlet.apply` e `replica.start` (FR-001 a FR-003);
  - uma recusa de `bridge.apply` para a réplica antes de `quadlet.apply` (FR-004);
  - a réplica já em execução também envia a ponte de novo (FR-005).

## Fora deste plano

Colisão de nome entre ambientes e remoção de ponte: ver `docs/debt.md`.

## Validação em VM real (parcial)

No VM `scalia-test` (OrbStack, LXC), como root, rodei os três comandos que `planBridge` gera, com o nome `scalia-e20883dd` (pairBridgeName de `env_prod`) e o endereço `10.96.16.1/27`: a ponte foi criada, ficou com o endereço e o MTU 1420 e subiu. Uma segunda aplicação devolveu "File exists" no `link add` (que o agente trata como sucesso) e reaplicou endereço e MTU sem erro. Depois a ponte foi removida.

Não validado: SC-004 (uma réplica real subindo sobre a ponte). Isso exige o agente rodando no VM, e o LXC não entrega as credenciais do systemd que o agente usa.
