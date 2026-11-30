# Feature Specification: Confiabilidade do backup de bancos gerenciados

**Feature Branch**: `feat/foundation-mvp` (no branch created)

**Created**: 2026-11-30

**Approval**: aprovada pelo desenvolvedor na sessão de 2026-11-30 ("aprovado"), com as três decisões das Assumptions (banco no ar depois do limite, limite de 25% entre 1 e 16 GiB, `backup_stale` por idade desligado); o time pode reverter o Status a qualquer momento.

**Status**: Approved

**Input**: User description: "Managed database backup reliability. Três histórias independentes: (1) backup e restore com tempo previsível num object store remoto; (2) os fatos do backup (último backup, atraso do WAL, falhas de arquivamento) chegam ao painel, que hoje não grava `last_backup_at` nem `wal_lag_seconds`; (3) proteger o volume do banco quando o object store fica fora do ar. A base é a revisão do backup de 2026-11-30 (`docs/debt.md`, `specs/001-foundation-mvp/gate-report.md`)."

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Backup e restore com tempo previsível num object store remoto (Priority: P1)

Quando o desenvolvedor cria um banco gerenciado, faz o primeiro backup ou restaura até um ponto no tempo, a operação termina em tempo compatível com o RTO de 2 horas, mesmo com o object store do cliente em outra rede. Hoje cada arquivo do banco vira um objeto no store, enviado por um único processo: um banco de 205 MB com 1005 arquivos levou 319 s para o backup completo e 158 s para o restore completo na Magalu.

**Why this priority**: o RTO de 2 horas (ADR-029) não se sustenta com um banco de tamanho real se o tempo cresce com o número de arquivos. É também a mudança mais isolada: só altera a configuração do pgBackRest que o agente gera, e já está medida.

**Independent Test**: na VM de teste da Magalu (2 vCPUs), criar um banco com cerca de 200 MB, fazer o backup completo e restaurar três vezes; comparar a mediana com 319 s e 158 s de hoje. Depois, restaurar um repositório feito antes da mudança.

**Acceptance Scenarios**:

1. **Given** um banco de cerca de 200 MB num store remoto, **When** o agente faz o backup completo, **Then** ele termina em até 90 s (mediana de 3 execuções).
2. **Given** o mesmo banco, **When** o agente faz o restore completo, **Then** ele termina em até 30 s (mediana de 3 execuções).
3. **Given** um repositório com um backup completo feito antes desta mudança, **When** o agente restaura esse backup com a configuração nova, **Then** os arquivos restaurados são os mesmos e a verificação do repositório passa.
4. **Given** esse repositório antigo, **When** o agente faz um backup incremental com a configuração nova, **Then** o incremental e o completo antigo restauram e a verificação passa.

---

### User Story 2 - Os fatos do backup chegam ao painel (Priority: P2)

Quando um banco gerenciado roda, o painel conhece o horário do último backup, o atraso do arquivamento de WAL e as falhas de arquivamento, e mostra o horário do último backup na tela do banco. Os alertas existentes (`backup_stale`, `wal_lag`) passam a refletir o estado real. Hoje nada grava `last_backup_at` nem `wal_lag_seconds`: só existem leitores. Um banco real teria o alerta "nenhum backup registrado" para sempre, e o `wal_lag` nunca dispararia.

**Why this priority**: sem isso, o painel não sabe se o PITR funciona. É pré-requisito da história 3, porque descartar WAL sem alerta seria perder o PITR em silêncio.

**Independent Test**: com um agente de teste e o painel, completar um backup e confirmar que o painel mostra o horário em até 2 minutos; parar de enviar relatórios e confirmar o alerta de estado desconhecido em até 3 minutos.

**Acceptance Scenarios**:

1. **Given** um banco com o primeiro backup completo concluído, **When** o agente envia o relatório seguinte, **Then** o painel mostra o horário e o tipo desse backup em até 2 minutos.
2. **Given** um banco com o WAL arquivado em dia e o último backup com mais de 5 minutos, **When** o painel avalia o banco, **Then** nenhum alerta `backup_stale` é gerado.
3. **Given** um banco cujo arquivamento de WAL está 6 minutos atrasado, **When** o painel avalia o banco, **Then** o alerta `wal_lag` é gerado com o atraso na causa.
4. **Given** um banco que parou de enviar relatórios há mais de 3 minutos, **When** o painel avalia o banco, **Then** ele gera um alerta de estado desconhecido e não trata o último atraso como atual.
5. **Given** um banco em criação, **When** o primeiro backup ainda não terminou, **Then** nenhum alerta de atraso nem de estado desconhecido é gerado nos primeiros 15 minutos.

---

### User Story 3 - O volume do banco sobrevive à queda do store (Priority: P3)

Quando o object store do cliente fica fora do ar, o banco continua aceitando escritas. O WAL que não pôde ser enviado se acumula até um limite; passado o limite, o agente descarta a fila, o painel alerta que o PITR se perdeu a partir daquele horário, e o alerta só some depois de um novo backup completo. Hoje não há limite: uma queda longa enche `pg_wal` e o Postgres para por completo.

**Why this priority**: evita a parada total do banco, mas só é seguro depois da história 2, porque o descarte precisa de alerta. A política segue a orientação do próprio pgBackRest: melhor perder o backup do que derrubar o banco.

**Independent Test**: na VM de teste, bloquear a saída para o store, gerar WAL acima do dobro do limite e confirmar que o banco aceita escritas, que `pg_wal` fica abaixo do limite mais um lote e que o alerta de WAL descartado aparece em até 2 minutos. Depois liberar o store, fazer um backup completo e confirmar que o alerta some e que um PITR para um horário posterior funciona.

**Acceptance Scenarios**:

1. **Given** o store inacessível e o WAL pendente abaixo do limite, **When** o store volta, **Then** o agente envia o WAL pendente em ordem e o atraso volta a 0 em até 5 minutos, sem descarte.
2. **Given** o store inacessível e o WAL pendente acima do limite, **When** o agente verifica a fila, **Then** o banco continua aceitando escritas, a fila é descartada e o horário do primeiro segmento descartado é registrado.
3. **Given** um descarte de WAL, **When** o painel avalia o banco, **Then** o alerta de WAL descartado é gerado em até 2 minutos, com o horário a partir do qual o PITR não é possível e a correção indicada.
4. **Given** o alerta de WAL descartado, **When** um backup completo termina com sucesso, **Then** o alerta some em até 2 minutos e um PITR para um horário posterior a esse backup funciona.

---

### Edge Cases

- Na criação do banco, o Postgres tenta arquivar o primeiro WAL antes de o repositório existir e falha algumas vezes (8 falhas observadas na VM). Essas falhas não geram alerta enquanto o primeiro backup completo não termina, até 15 minutos (FR-014).
- Banco de preview sem storage: não tem backup nem relatório de backup, e continua sem alerta (bug `preview-backup-alert`).
- Agente parado ou VM fora do ar: os relatórios param, e o painel alerta estado desconhecido em vez de manter o último valor (FR-013).
- VM de 1 vCPU: backup e restore usam 1 processo.
- Um PITR para um horário dentro de um intervalo de WAL descartado não é possível; o restore recusa com a causa e o horário a partir do qual o PITR volta a funcionar.
- Banco criado antes desta mudança: adota a configuração nova sem recriar o volume nem o repositório, e o repositório antigo continua restaurável (FR-005, FR-006).
- Relógio do agente diferente do painel: o atraso é enviado como duração em segundos, e o horário do último backup vem do próprio repositório, então a diferença entre os relógios não muda o alerta.
- O store volta no meio do envio da fila: o agente retoma do segmento seguinte ao último arquivado, sem duplicar nem pular segmentos.

## Requirements _(mandatory)_

### Functional Requirements

**História 1: tempo do backup e do restore**

- **FR-001**: When o agente gera a configuração de backup de um banco gerenciado, the system MUST agrupar os arquivos pequenos em pacotes no repositório, em todo tipo de backup (completo, diferencial e incremental).
- **FR-002**: When o agente gera a configuração de backup, the system MUST NOT ligar o backup incremental por bloco, porque ele deixa o restore completo mais lento (45 a 54 s contra 5 a 11 s na medição).
- **FR-003**: When um restore roda (o banco não está atendendo), the system MUST usar todas as vCPUs da VM na transferência; when um backup roda, the system MUST usar metade das vCPUs, arredondada para baixo e nunca menos de uma.
- **FR-004**: When o agente gera a configuração, the system MUST receber a contagem de vCPUs como valor de entrada vindo dos fatos da VM, e a geração do texto MUST continuar pura (a mesma entrada gera o mesmo texto).
- **FR-005**: When um repositório tem backups feitos antes desta mudança, the system MUST restaurar qualquer um deles, e um backup incremental feito depois da mudança sobre um completo antigo MUST restaurar e passar na verificação do repositório.
- **FR-006**: When um banco criado antes desta mudança tem sua configuração gerada de novo, the system MUST aplicar as opções novas sem recriar o banco, o volume ou o repositório.

**História 2: fatos do backup no painel**

- **FR-007**: When um backup (completo, diferencial ou incremental) termina, the system MUST registrar no painel o horário de término e o tipo, em até 2 minutos.
- **FR-008**: While um banco gerenciado roda, the system MUST fazer o agente relatar, no mínimo a cada minuto, o atraso do arquivamento de WAL em segundos (o tempo que o segmento mais antigo aguarda envio, ou 0 se nenhum aguarda), o número de tentativas de arquivamento que falharam desde o último sucesso e o horário do último segmento arquivado.
- **FR-009**: When o agente envia um relatório de fatos do backup, the system MUST validá-lo contra um contrato definido uma única vez em `packages/contracts` e usado pelos dois lados; um relatório fora do contrato MUST ser recusado com causa e correção, sem gravar nada.
- **FR-010**: When um relatório nomeia um banco que não está na VM que o enviou, the system MUST recusá-lo e não gravar nada.
- **FR-011**: When o último backup de um banco tem mais que o RPO mas o atraso do WAL está dentro do RPO, the system MUST NOT gerar `backup_stale`; the system MUST gerar `backup_stale` somente quando nenhum backup foi registrado para o banco.
- **FR-012**: When o atraso do WAL é maior que o RPO, the system MUST gerar o alerta `wal_lag` com o atraso na causa.
- **FR-013**: When nenhum relatório de um banco chega por mais de 3 minutos, the system MUST gerar um alerta de estado desconhecido do backup e MUST NOT tratar o último atraso recebido como atual.
- **FR-014**: While um banco não tem o primeiro backup completo, the system MUST NOT gerar `wal_lag` nem o alerta de estado desconhecido, por até 15 minutos desde a criação; depois desse prazo, os alertas passam a valer.

**História 3: proteção do volume**

- **FR-015**: When o agente gera a configuração de um banco com backup, the system MUST arquivar o WAL de forma assíncrona, com um diretório de fila próprio, e limitar o WAL pendente a 25% do espaço livre do volume na criação, com mínimo de 1 GiB e máximo de 16 GiB.
- **FR-016**: When o WAL pendente passa do limite, the system MUST manter o banco aceitando escritas, descartar o WAL pendente e registrar o horário do primeiro segmento descartado; o banco MUST NOT parar por falta de espaço de WAL causada pelo arquivamento.
- **FR-017**: When há descarte de WAL, the system MUST gerar um alerta de WAL descartado em até 2 minutos, com o horário a partir do qual o PITR não é possível e a correção indicada; o alerta MUST permanecer até um backup completo terminar depois do descarte.
- **FR-018**: When um backup completo termina com sucesso depois de um descarte, the system MUST limpar o alerta de WAL descartado em até 2 minutos, e o PITR passa a ser contínuo a partir desse backup.
- **FR-019**: When o store está inacessível e o WAL pendente está abaixo do limite, the system MUST NOT descartar WAL; when o store volta, the system MUST enviar o WAL pendente em ordem, sem duplicar nem pular segmentos, e o atraso MUST voltar a 0 em até 5 minutos.
- **FR-020**: When um restore pede um horário dentro de um intervalo de WAL descartado, the system MUST recusar com a causa e o horário a partir do qual o PITR é possível, antes de alterar qualquer volume.

### Key Entities _(include if feature involves data)_

- **Fatos do backup**: por banco, o horário e o tipo do último backup, o atraso do arquivamento (duração em segundos), as tentativas de arquivamento que falharam desde o último sucesso, o horário do último segmento arquivado e, quando existe, o horário do primeiro segmento descartado.
- **Limite da fila de WAL**: o tamanho máximo de WAL pendente de um banco, derivado do espaço livre do volume na criação.
- **Intervalo de WAL descartado**: o período sem WAL no repositório depois de um descarte; vai do primeiro segmento descartado ao próximo backup completo.
- **Alerta de backup**: `backup_stale`, `wal_lag` e `storage_unreachable` (já existem), mais o de WAL descartado e o de estado desconhecido.

## Interfaces

| Kind | Name | Frame (UI) / behavior summary | States or errors to cover | Breaking? |
|---|---|---|---|---|
| event | Relatório de fatos do backup (agente para o painel) | Um relatório por banco, no mínimo a cada minuto; o contrato fica em `packages/contracts` e os dois lados o importam. | fora do contrato, banco que não é da VM, VM desconhecida, relatório repetido ou fora de ordem | no: é um evento novo |
| alert | `backup_stale` | Passa a disparar só quando nenhum backup foi registrado (FR-011). | banco de preview sem storage (sem alerta) | yes: hoje dispara também com backup mais velho que o RPO; a regra antiga nunca poderia ficar verde com backups diários |
| alert | `wal_lag` | Já existe; passa a ter dado real (FR-012). | em criação (carência de 15 min) | no |
| alert | WAL descartado | Novo: horário a partir do qual o PITR não é possível, correção indicada (FR-017). | persiste até um backup completo | no: é novo |
| alert | Estado desconhecido do backup | Novo: relatórios pararam por mais de 3 minutos (FR-013). | agente parado, VM fora do ar | no: é novo |
| screen | Tela do banco (web) | Sem tela nova: o campo de último backup, que hoje chega vazio, passa a mostrar o horário gravado. | vazio (sem backup), com dado, estado desconhecido | no |
| operation | `db.create`, restore e geração da configuração do agente | A configuração ganha empacotamento, paralelismo por vCPU e fila de WAL; o formato das operações não muda além do valor de entrada de vCPUs. | recusa com causa e correção | no |

## Business Rules

```mermaid
flowchart TD
  A[Relatório do agente ou ausência dele] --> B{Chegou nos últimos 3 min?}
  B -- não --> C[Alerta de estado desconhecido] -->|FR-013| Z[Fim]
  B -- sim --> D{Banco com primeiro backup completo?}
  D -- não, até 15 min --> E[Sem alerta de atraso] -->|FR-014| Z
  D -- sim --> F{Algum backup registrado?}
  F -- não --> G[backup_stale] -->|FR-011| Z
  F -- sim --> H{Atraso do WAL maior que o RPO?}
  H -- sim --> I[wal_lag] -->|FR-012| Z
  H -- não --> J{Há WAL descartado sem backup completo depois?}
  J -- sim --> K[Alerta de WAL descartado] -->|FR-017| Z
  J -- não --> L[Sem alerta] --> Z
```

```mermaid
flowchart TD
  A[Store inacessível] --> B{WAL pendente acima do limite?}
  B -- não --> C[Acumula e mantém o banco no ar] -->|FR-019| D[Store volta: envia em ordem]
  B -- sim --> E[Descarta a fila e registra o horário] -->|FR-016| F[Banco segue aceitando escritas]
  F --> G[Alerta de WAL descartado] -->|FR-017| H{Backup completo depois do descarte?}
  H -- sim --> I[Alerta some, PITR contínuo desse backup em diante] -->|FR-018| J[Fim]
  H -- não --> G
```

## Out of Scope

- Agendamento dos backups e um alerta por idade do backup baseado nele (hoje só o primeiro completo é feito na criação). A regra antiga de `backup_stale` por idade usava o RPO e fica desligada até existir um agendamento.
- Política de retenção, Object Lock e outros provedores de S3: a prova desta spec é na Magalu.
- O driver de restore do painel (`database.restore`) e a CLI de restore.
- Backup incremental por bloco, troca do tipo de compressão e da criptografia.
- Telas novas do painel e um destino de notificação: os alertas continuam indo ao log, como hoje (T069).

## Assumptions

- A medição que embasa a história 1 foi feita na Magalu (br-ne1), numa VM de 2 vCPUs, com um banco de 205 MB e 1005 arquivos, criptografia `aes-256-cbc`, de 1 a 3 amostras e com variância alta (um backup só com pacotes levou de 23 s a 86 s); os limites dos critérios têm folga sobre isso.
- A política da história 3 é manter o banco no ar e perder o PITR depois do limite, como recomenda a documentação do pgBackRest. Quem aprovar a spec confirma essa política; a alternativa (parar o banco) preserva o backup e derruba o serviço.
- O RPO continua de 5 minutos (RNF-12) e mede a perda de dados pelo atraso do WAL, não pela idade do backup.
- O agente e o painel já têm um canal de relatórios (as métricas), e o relatório de backup usa o mesmo canal; esta spec não muda o transporte.
- O espaço livre do volume na criação é conhecido pelo agente; 25% com mínimo de 1 GiB e máximo de 16 GiB são os valores iniciais e podem ser ajustados no plano.
- Bancos já criados recebem a configuração nova na próxima vez que o agente a gerar (reinício do agente após a atualização ou troca de unidade), sem migração de dados.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: na VM de teste da Magalu (2 vCPUs, banco de cerca de 200 MB com cerca de 1000 arquivos), a mediana de 3 execuções é de até 90 s para o backup completo e até 30 s para o restore completo (hoje 319 s e 158 s).
- **SC-002**: 100% dos repositórios com backups feitos antes da mudança restauram e passam na verificação com a configuração nova, incluindo um incremental novo sobre um completo antigo.
- **SC-003**: em até 2 minutos depois de um backup terminar, o painel mostra o horário e o tipo dele (verificado com um agente de teste e na VM).
- **SC-004**: com o WAL em dia e o último backup mais velho que o RPO, 0 alertas `backup_stale` em 10 avaliações seguidas; sem nenhum backup registrado, 1 alerta por avaliação até o primeiro backup.
- **SC-005**: com o store inacessível e WAL gerado acima do dobro do limite, o banco aceita escritas durante todo o teste, `pg_wal` fica abaixo do limite mais um lote, e o alerta de WAL descartado aparece em até 2 minutos (verificado na VM, bloqueando a saída para o store).
- **SC-006**: depois que o store volta e um backup completo termina, o alerta de WAL descartado some em até 2 minutos e um PITR para um horário posterior a esse backup funciona.
- **SC-007**: com os relatórios parados por 3 minutos, o alerta de estado desconhecido aparece na avaliação seguinte (até 1 minuto depois).
- **SC-008** (post-release): nenhum banco de produção para por falta de espaço no diretório de WAL por causa de falha de arquivamento.
