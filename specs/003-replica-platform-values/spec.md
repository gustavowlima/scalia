# Feature Specification: Valores de plataforma das réplicas

**Feature Branch**: `003-replica-platform-values`

**Created**: 2026-11-28

**Status**: Approved

**Input**: User description: "Registrar os valores de plataforma que uma réplica precisa (repositório da imagem por release; comando, rede, UID e limite de processos por serviço) para que as réplicas deixem de ser recusadas. Hoje o painel grava o tamanho do serviço e o digest da release, mas não esses valores, e `apps/api/src/deploy/replica-start.ts` recusa toda réplica com 'no recorded image repository, command or network'."

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Registrar os valores de um serviço e publicar (Priority: P1)

Um desenvolvedor do time interno cria ou altera um serviço e informa o comando de início do app, o usuário não-root e o limite de processos. A rede é derivada do ambiente do serviço e do VM onde a réplica roda. Na release, o repositório da imagem é informado junto com o digest. Ao publicar, o painel renderiza a unidade da réplica com esses valores e envia ao VM. Nenhum valor é adivinhado a partir da imagem.

**Why this priority**: sem esses valores nenhuma réplica sobe em produção. É o bloqueio direto do fluxo central de publicação.

**Independent Test**: criar um serviço com todos os valores e uma release com repositório e digest; publicar; confirmar que a unidade enviada ao VM contém o repositório, o comando, a rede, o UID e o limite informados.

**Acceptance Scenarios**:

1. **Given** um serviço com comando, UID e limite de processos registrados e uma release com repositório e digest, **When** o desenvolvedor publica, **Then** a réplica é renderizada com esses valores e enviada ao VM.
2. **Given** um serviço sem comando registrado, **When** o desenvolvedor publica, **Then** nenhuma réplica é iniciada, a causa nomeia o comando ausente e a correção diz o que registrar.
3. **Given** uma release sem repositório de imagem, **When** o desenvolvedor tenta registrá-la sem repositório, **Then** o registro é recusado com a mensagem do campo faltante.

---

### User Story 2 - Serviços antigos continuam recusados até serem completados (Priority: P2)

Serviços e releases criados antes desta mudança não têm valores de plataforma. Eles não são recusados em silêncio nem ganham valores inventados: a publicação continua recusada com a causa nomeando o que falta, até o desenvolvedor registrar os valores.

**Why this priority**: evita que um deploy antigo passe a rodar com valores que ninguém escolheu.

**Independent Test**: com um serviço criado antes da mudança, publicar; confirmar recusa com causa nomeando os campos vazios e nenhum valor gravado pelo sistema.

**Acceptance Scenarios**:

1. **Given** um serviço anterior à mudança, **When** alguém publica, **Then** a publicação é recusada e a causa lista os campos vazios.
2. **Given** a mesma publicação depois de o desenvolvedor registrar os valores, **When** publica, **Then** a réplica sobe.

---

### User Story 3 - Trilha de auditoria das mudanças de valores (Priority: P3)

Quem altera um valor de plataforma deixa registro na trilha de auditoria da organização: quem mudou, o serviço ou release, o campo e o valor anterior.

**Why this priority**: esses valores definem o que roda com privilégio no VM; a alteração precisa ser rastreável.

**Independent Test**: alterar o UID de um serviço e consultar a auditoria; o evento aparece com ator, campo e valor anterior.

**Acceptance Scenarios**:

1. **Given** um serviço com UID 10001, **When** um membro com permissão de escrita muda para 10002, **Then** a auditoria registra a mudança com o valor anterior 10001.

---

### Edge Cases

- Comando com argumento vazio ou lista vazia: recusado, com a posição do argumento na causa.
- Campo de rede enviado pelo desenvolvedor: recusado; a rede é derivada do par do serviço.
- UID zero (root): recusado.
- Limite de processos abaixo do mínimo sob gVisor: recusado com o mínimo na correção.
- Repositório informado com tag ou digest no nome: recusado; o digest já vem do campo próprio.
- Alteração dos valores enquanto uma réplica está rodando: as réplicas já em execução não mudam; só novas réplicas usam os valores novos.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: When a developer creates or updates a release, the system MUST require an image repository, store it with the release, and refuse a repository that contains a tag or a digest.
- **FR-002**: When a developer sets a service's command, the system MUST store it as an ordered list of at least one argument, refuse an empty argument, and refuse more than 64 arguments or more than 4096 characters in total.
- **FR-003**: The system MUST NOT accept a network value from a developer. When a replica is placed on a VM, its network MUST be the (project, environment) pair of its service on that VM.
- **FR-004**: When a developer sets a service's run user, the system MUST accept only a whole number from 1 to 2147483647 and refuse 0.
- **FR-005**: When a developer sets a service's pids limit, the system MUST accept only a whole number from 256 to 4096.
- **FR-006**: When a deploy starts a replica and any value in FR-001, FR-002, FR-004 or FR-005 is missing, the system MUST refuse the replica before any unit reaches a VM, name every missing value in the cause, and state the fix; running replicas stay as they are.
- **FR-007**: When a deploy starts a replica and all values are present, the system MUST build the replica unit from the recorded values and pass it to the unit renderer, which decides whether to write it.
- **FR-008**: The system MUST NOT infer any of these values from the image, from another release or from a previous service.
- **FR-009**: When a member changes one of these values, the system MUST write an audit event with the actor, the target, the field and the previous value.
- **FR-010**: Members who can read a service MUST be able to read its platform values; only members who can write the service MUST be able to change them.
- **FR-011**: The system MUST apply new values only to replicas started after the change.

### Key Entities

- **Release**: a published version of a service. Gains the image repository; the digest already exists.
- **Service**: a deployable unit of a project. Gains the command, the run user and the pids limit; the size already exists. Its network is derived from its (project, environment) pair, not stored.
- **Replica unit**: the rendered unit that runs one replica on a VM. Built only from the recorded values.

## Interfaces

| Kind | Name | Frame (UI) / behavior summary | States or errors to cover | Breaking? |
|---|---|---|---|---|
| endpoint | release create / update | adds the `repository` field (FR-001) | missing repository, repository with tag or digest, unauthorized, not found | no: new field; existing releases keep their value and are refused at deploy until it is set |
| endpoint | service create / update | adds `command`, `runUser`, `pidsLimit` (network is not accepted) (FR-002, FR-004, FR-005) | invalid argument, UID 0, pids below 256, unauthorized, not found | no: new fields; existing services are refused at deploy until they are set |
| endpoint | deploy (start replica) | refusal names the missing values (FR-006); no change to the success path | missing values, invalid values, render refused, no VM available | no |
| command | CLI equivalent of the endpoints above | same fields and same refusals | same as the endpoints | no |

Frames: none found in the design source for this change. The web screens that show these fields belong to the web spec (`specs/002-web`); this spec defines the API and the CLI. Suggestion for the web side: `impeccable shape` on the service settings screen.

## Personal Data

Not applicable: the values describe the application and the platform, not people. The audit event (FR-009) records the actor, who is already a member of the organization and is covered by the existing audit trail.

## Business Rules

```mermaid
flowchart TD
  A[Deploy starts a replica] --> B{Release has repository? FR-001}
  B -- no --> R[Refuse: name the repository, no replica started]
  B -- yes --> C{Service has command, run user and pids limit? FR-002, FR-004, FR-005}
  C -- any missing or invalid --> R2[Refuse: name every missing value, no unit sent]
  C -- all present --> D{Replica placed on a VM with the pair of its service? FR-003}
  D -- no pair on that VM --> R2
  D -- yes --> E[Build unit from recorded values and the pair's network, FR-007]
  E --> F{Renderer accepts? FR-007}
  F -- no --> R3[Refuse: cause from the renderer, no unit sent]
  F -- yes --> G[Send unit to the VM; new values apply to this replica only, FR-011]
```

## Out of Scope

- Default values for command, run user or pids limit (the platform does not guess them).
- Changes to the unit renderer, to the VM agent or to the image pipeline.
- Screens in the web app for these fields (specified in `specs/002-web`).
- Changing values of replicas that are already running.
- Bootc images, TPM sealing and the 24-hour gate (tracked in `specs/001-foundation-mvp`).

## Decisions

Decided by the project owner on 2026-11-28 ("siga com recomendado"). These are the recommended options.

1. **UID and pids limit**: recorded per service (FR-004 and FR-005). No platform default: a value nobody chose is never used.
2. **Network**: not recorded. The replica's network is the (project, environment) pair of its service on the VM where the replica is placed, assigned by the existing address plan (`apps/api/src/network/ipam.ts`). The API does not accept a network value. This replaces the earlier recommendation, which assumed a free choice; the pair is not a free choice.
3. **Service update**: `service.update` is a stub today (`NotImplemented`). This feature implements it for the three service values only (command, run user, pids limit); the other update fields stay as they are. Without it, services created before this change could never receive values.
4. **Repository scope**: per release (FR-001), next to the digest of that image. Not per service.

## Assumptions

- The image repository is known when the release is created; the publish step already receives the digest.
- The (project, environment) pair on a VM already exists (`ipam.ts`: a /27 per pair); the replica's network is that pair.
- Members who can deploy a service can also change its values; the existing roles define who can write (FR-010).
- The renderer and the rules for the unit (`packages/contracts/src/replica-unit.ts`) stay as they are.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: 100% of replica starts of a service with all values recorded reach the VM as a unit built from those values (pre-release: automated tests covering FR-006 and FR-007).
- **SC-002**: 100% of replica starts with a missing or invalid value are refused before any unit is sent, and the cause names every missing field (pre-release: automated tests).
- **SC-003**: No replica starts with a value the platform chose by itself (pre-release: a test that deploys a service with no values and finds no unit sent).
- **SC-004**: A developer records the four service values and the release repository in under 3 minutes (post-release).
- **SC-005**: Every change of a platform value appears in the audit trail with actor and previous value (pre-release: automated tests covering FR-009).
