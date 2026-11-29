# Feature Specification: Firewall por VM aplicado pelo painel

**Feature Branch**: `feat/foundation-mvp` (no branch created)

**Created**: 2026-11-29

**Approval**: aprovada pelo desenvolvedor na sessão de 2026-11-29 ("Prossiga faça você mesmo"); o time pode reverter o Status a qualquer momento.

**Status**: Approved

**Input**: User description: "O painel calcula e aplica o ruleset de firewall de cada VM. Hoje `renderNftables` existe e tem testes, mas nenhum caminho do painel o chama; em produção, as VMs rodam sem a restrição de entrada corrigida no bug `nftables-edge-ingress` (.specify/bugs/nftables-edge-ingress/). Cada VM recebe o ruleset calculado a partir das réplicas dos pares que ela hospeda e dos endereços WireGuard das VMs de borda; é enviado pela operação `nftables.apply` já existente."

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Porta declarada só para a borda (Priority: P1)

Quando o painel conhece uma VM com réplicas, ele envia a essa VM um firewall que abre a porta declarada de cada réplica apenas para os endereços WireGuard das VMs de borda. Nenhuma outra VM da malha alcança essa porta.

**Why this priority**: é a restrição de isolamento que o bug `nftables-edge-ingress` corrigiu no renderizador. Sem o envio pelo painel, a correção não chega a nenhuma VM de produção.

**Independent Test**: com duas VMs e uma réplica de cada projeto, publicar as réplicas; confirmar que o agente de cada VM recebe `nftables.apply` com o conjunto `edges` contendo os endereços de borda, e que uma réplica de outro projeto numa terceira VM não alcança a porta declarada.

**Acceptance Scenarios**:

1. **Given** uma VM com uma réplica de porta declarada e uma VM de borda na malha, **When** o painel publica a réplica, **Then** o agente recebe `nftables.apply` cujo conjunto `edges` contém só o endereço WireGuard da borda.
2. **Given** a mesma VM, **When** uma réplica de outro projeto numa VM que não é de borda tenta a porta declarada, **Then** a conexão é recusada pelo firewall da VM.
3. **Given** uma VM sem nenhuma borda na malha, **When** o painel calcula o ruleset, **Then** nenhuma porta declarada é aberta para a malha.

---

### User Story 2 - O ruleset acompanha a mudança (Priority: P2)

Quando uma réplica, uma porta declarada, uma borda ou uma VM muda, o painel recalcula o ruleset das VMs afetadas e o reenvia. A VM não fica com um ruleset que não corresponde ao estado do painel.

**Why this priority**: um ruleset desatualizado mantém uma porta aberta depois que a réplica foi removida, ou fecha uma porta que a borda ainda precisa.

**Independent Test**: remover uma réplica, depois adicionar uma borda; confirmar que cada mudança gera um novo `nftables.apply` na VM afetada, com o conjunto correspondente ao novo estado.

**Acceptance Scenarios**:

1. **Given** uma réplica com porta declarada numa VM, **When** a réplica é removida, **Then** o próximo `nftables.apply` daquela VM não contém mais a porta dessa réplica.
2. **Given** uma VM de borda nova na malha, **When** ela entra, **Then** todas as VMs com réplicas de porta declarada recebem `nftables.apply` com a borda incluída.

---

### User Story 3 - Falha de aplicação visível e sem tabela pela metade (Priority: P3)

Quando o agente recusa ou não consegue aplicar o ruleset, o desenvolvedor vê a causa e a VM mantém o último ruleset válido, ou nenhum, nunca um ruleset parcial.

**Why this priority**: uma aplicação parcial deixa regras de bloqueio sem as de aceitação e pode cortar o tráfego da borda sem aviso.

**Independent Test**: enviar um ruleset que o agente recusa; confirmar que a causa aparece no painel e que a tabela na VM é a anterior, sem regras pela metade.

**Acceptance Scenarios**:

1. **Given** o agente recusa `nftables.apply`, **When** o painel processa a resposta, **Then** o desenvolvedor vê a operação, a VM e a causa informada pelo agente.
2. **Given** a aplicação falha no meio, **When** o agente restaura o estado, **Then** a tabela `inet scalia` na VM é igual à anterior à tentativa.

---

### Edge Cases

- VM sem réplica nenhuma: o painel não envia ruleset novo a ela, ou envia um ruleset vazio, conforme a regra de Business Rules.
- Borda removida enquanto uma réplica ainda a usa: a porta deixa de ser aberta para essa borda na próxima aplicação, e a réplica não é retirada por causa disso.
- Porta declarada inválida (fora de 1–65535): o painel recusa o cálculo antes de enviar qualquer ruleset.
- Duas aplicações simultâneas para a mesma VM: prevalece a última versão calculada, sem mistura das duas.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: When o painel calcula o ruleset de uma VM, the system MUST incluir uma regra de entrada por par com réplicas de porta declarada, liberando a porta só para os endereços WireGuard das bordas.
- **FR-002**: When uma VM não tem borda na malha, the system MUST não abrir nenhuma porta declarada para a malha.
- **FR-003**: When o painel envia o ruleset, the system MUST usar a operação `nftables.apply` já existente, com o cabeçalho `add table` e `delete table` exigido pelo contrato do agente.
- **FR-004**: When uma réplica, uma porta declarada, uma borda ou uma VM muda, the system MUST recalcular e reenviar o ruleset de cada VM afetada.
- **FR-005**: When uma porta declarada é inválida, the system MUST recusar o cálculo antes de enviar qualquer ruleset àquela VM.
- **FR-006**: When o agente recusa a aplicação, the system MUST mostrar ao desenvolvedor a operação, a VM e a causa, sem marcar a réplica como aplicada.
- **FR-007**: When a aplicação falha no meio, the system MUST deixar a tabela `inet scalia` igual à anterior à tentativa, sem regras parciais.

- **FR-008**: When uma VM se registra, the system MUST atribuir a ela um endereço WireGuard único na faixa `10.200.0.0/16` e gravá-lo no registro da VM, antes de a VM receber qualquer operação.
- **FR-009**: When o painel calcula o ruleset de uma VM, the system MUST usar como bordas somente as VMs com papel de borda que têm endereço WireGuard gravado.

### Key Entities _(include if feature involves data)_

- **Ruleset de VM**: conjunto de pares com réplicas na VM, com a ponte, os endereços das réplicas, as portas declaradas e os endereços WireGuard das bordas.
- **Borda**: VM com papel de borda na malha; seu endereço WireGuard é o único que alcança as portas declaradas.

## Interfaces

| Kind | Name | Frame (UI) / behavior summary | States or errors to cover | Breaking? |
|---|---|---|---|---|
| operation | `nftables.apply` (agente) | Já existe no contrato (`packages/contracts/src/agent-operations.ts`); o painel passa a enviá-la. | recusa do agente, falha no meio, tabela anterior mantida | no |

Nenhuma tela nova. Nenhum endpoint do painel muda de forma.

## Business Rules

```mermaid
flowchart TD
  A[Mudança em réplica, porta, borda ou VM] --> B{VM tem réplica?}
  B -- não --> C[Sem ruleset novo para a VM]
  B -- sim --> D{Porta declarada válida?}
  D -- não --> E[Recusa o cálculo, nada é enviado] -->|FR-005|F[Erro visível]
  D -- sim --> G{Há borda na malha?}
  G -- não --> H[Ruleset sem porta aberta à malha] -->|FR-002|I[Envio]
  G -- sim --> J[Porta aberta só às bordas] -->|FR-001|I
  I --> K{Agente aplica?}
  K -- sim --> L[Ruleset atual] 
  K -- não --> M[Tabela anterior mantida, causa visível] -->|FR-006, FR-007|N[Fim]
```

## Out of Scope

- Regras de saída (egress) e a regra de acesso público da VM; continuam como estão.
- Criação de VM de borda e o papel de borda em si: só se usa o papel que a VM já registra.
- Configurar o `wg0` nas VMs (ver Assumptions).
- Migração de ruleset de VMs já existentes além do reenvio pelo painel.
- Mudanças no renderizador `renderNftables` além do que a correção `nftables-edge-ingress` já cobre.

## Assumptions

- O painel já conhece, por VM, as réplicas, as portas declaradas e o papel de cada VM na malha.
- Os endereços WireGuard das VMs não eram gravados pelo painel. Esta spec passa a gravá-los no registro da VM (FR-008), na faixa `10.200.0.0/16`.
- Configurar o `wg0` dentro da VM (`renderWireguardPeers`) não é chamado por nenhum caminho do painel. Esta spec não liga a malha; sem ela, a borda não alcança a réplica pelo túnel. Dependência declarada, fora do escopo.
- O agente já aplica `nftables.apply` e responde com sucesso ou causa; esta spec não muda o contrato do agente.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: em todos os testes de integração do painel, 100% dos rulesets enviados contêm o conjunto `edges` com somente os endereços das bordas, ou nenhuma porta declarada quando não há borda.
- **SC-002**: no teste de malha com duas VMs e três réplicas, a réplica de outro projeto não alcança nenhuma porta declarada; a borda alcança a porta declarada e nenhuma porta não declarada.
- **SC-003**: em cada mudança de réplica, borda ou porta declarada, a VM afetada recebe um novo ruleset antes da próxima publicação de réplica.
- **SC-004**: após uma recusa do agente, o desenvolvedor vê a causa em uma única tela de operações, e a tabela da VM permanece igual à anterior (verificado em teste de falha).
- **SC-005** (post-release): nenhuma VM de produção com réplica de porta declarada fica sem ruleset do painel por mais de um ciclo de sincronização.
