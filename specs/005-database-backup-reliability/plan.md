# Implementation Plan: Confiabilidade do backup de bancos gerenciados

**Branch**: `feat/foundation-mvp` (no branch created) | **Date**: 2026-11-30 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/005-database-backup-reliability/spec.md` (Status: Approved).

## Summary

Três mudanças ligadas pelo mesmo contrato de fatos do backup. (1) A configuração do pgBackRest que o agente gera passa a empacotar arquivos
pequenos, a paralelizar por vCPU e a limitar a fila de WAL (FR-001 a FR-006, FR-015). (2) O agente mede e relata os fatos do backup ao painel, que
os grava, e as regras de alerta passam a usá-los (FR-007 a FR-014). (3) Um descarte de WAL vira um alerta e um intervalo registrado, que o restore
respeita (FR-016 a FR-020). Todo requisito tem pelo menos um teste que roda no CI, e o CI ganha um serviço de Postgres e um job com Podman e um S3
local para o que só o pgBackRest real prova (ver [test-plan.md](./test-plan.md)).

## Technical Context

**Language/Version**: TypeScript 7 com Bun 1.4; Effect 4.1.7 no código de servidor (`apps/agent`, `apps/api`), como manda o `AGENTS.md`.

**Primary Dependencies**: `effect` (Schema, Rpc, Schedule, FileSystem, ChildProcessSpawner), Drizzle para o schema do painel; pgBackRest 2.60 dentro da imagem `images/postgres`.

**Storage**: Postgres do painel (colunas novas em `managed_database`, ver [data-model.md](./data-model.md)); o repositório de backup é o object store do cliente.

**Testing**: `bun test` (agente, API, contratos), com fakes de `apps/agent/test/support/fake-host`; testes com banco em `scalia_test`; um job de integração com Podman no CI.

**Target Platform**: VMs Linux com Podman 4.4 ou mais novo, systemd e AppArmor (Ubuntu 24.04 é o caso de prova).

**Project Type**: monorepo de serviços (`apps/agent`, `apps/api`, `packages/contracts`).

**Performance Goals**: SC-001 (backup completo até 90 s e restore completo até 30 s, mediana de 3, banco de cerca de 200 MB, VM de 2 vCPUs, Magalu).

**Constraints**: a geração da configuração é pura (FR-004); o contrato do relatório existe uma vez em `packages/contracts` (FR-009); tempos como valores `Schedule`; sem wrapper fino.

**Scale/Scope**: um relatório por banco por minuto; dezenas de bancos por organização no início.

## Constitution Check

A constituição do repositório (`.specify/memory/constitution.md`) é o template não preenchido: não há princípios nem seção Stack para
avaliar. O gate usado é o `AGENTS.md` (Effect nas bordas, contrato único, regras no modelo, Schedule como valor, sem wrapper fino, arquivo
abaixo de 1000 linhas). Resultado: passa. Dois arquivos que o plano toca já passam do limite de linhas e não crescem: `apps/api/src/rpc/handlers.ts`
(1714) e `apps/api/src/rpc/pg-store.ts` (1063), ambos no `docs/debt.md`. O código novo entra em arquivos novos, e o `pg-store.ts` só ganha o que a porta
`databases` exige (uma função), sem crescer além do necessário; se a mudança empurrar mais, ela vai para um módulo irmão.

## Decisions

| # | Decisão | Motivo e fonte |
|---|---|---|
| D1 | Configuração gerada: empacotamento ligado; backup por bloco desligado; paralelismo por comando (`[global:restore]` todas as vCPUs, `[global:backup]` metade, mínimo 1); arquivamento assíncrono com diretório de fila; limite da fila e tamanho de lote; `archive-timeout` no padrão. | Documentação do pgBackRest (Context7, `/websites/pgbackrest_configuration`): o empacotamento reduz o número de objetos e "é especialmente eficiente em S3"; o bloco exige o empacotamento; `process-max` vale 1 por padrão; existem seções por comando. Medido na Magalu (`docs/debt.md`): bloco piora o restore completo (45 a 54 s contra 5 a 11 s). |
| D2 | A contagem de vCPUs vem da sonda do host que o agente já tem (`hardware.cpus` em `apps/agent/src/exec/host-probe.ts`) e entra no renderizador como valor; o contrato `db.create` não muda. | O renderizador continua puro (FR-004) e não há campo novo na rede. |
| D3 | O limite da fila é 25% do espaço livre do volume de dados, entre 1 GiB e 16 GiB, calculado quando o agente gera a configuração e mantido se o arquivo já o tem. | Spec, FR-015. Manter o valor existente evita que a geração repetida o mude a cada passada. |
| D4 | Bancos já criados recebem a configuração nova por uma passada idempotente do agente-exec na partida (reescreve só o `pgbackrest.conf`; unidade, volume e repositório ficam). | FR-006. As opções vivem no `pgbackrest.conf`, não na unidade, então não há reinício do banco. |
| D5 | Os fatos saem pelo mesmo caminho das métricas: nova operação do exec (`db.backupFacts`, root, lê `pgbackrest info` em JSON e `pg_stat_archiver`) e um RPC novo `agent.backupFacts`, empurrado pelo agente-net a cada minuto. | Reaproveita o desenho de `apps/agent/src/net/metrics-push.ts` (exec socket, conexão própria, `RECONNECT`); o agente-net não é root e não acessa o Podman. |
| D6 | O descarte de WAL é detectado pelo aviso que o pgBackRest escreve no log do Postgres, lido pelo agente em cada rodada numa janela de 30 minutos (o painel guarda o episódio, então basta um relatório vê-lo; se o agente ficar fora do ar por mais de 30 minutos logo depois de um descarte, o aviso se perde, e o alerta de estado desconhecido já terá avisado que os relatórios pararam); o painel guarda o horário mais antigo do episódio e o fecha com o backup completo seguinte. Como o aviso é um evento, o painel é quem o mantém: o agente é sem estado. | A documentação confirma o aviso no log, mas não traz o texto exato; capturado na VM da Magalu em 2026-11-30 (pgBackRest 2.60, `archive-async`, fila de 1 MiB, store inacessível): `WARN: dropped WAL file '<segmento>' because archive queue exceeded <tamanho>`, uma linha por segmento descartado, com o horário do `podman logs --timestamps`. Durante o descarte o `pg_stat_archiver` mostra os segmentos como arquivados (contador sobe, pendentes 0, falhas paradas), então só o log revela o descarte. Fixture: `apps/agent/test/fixtures/backup/postgres-log-drop.txt`. Comparar o último WAL do Postgres com o máximo do repositório não basta, porque a diferença some assim que o store volta. |
| D7 | A recusa de um PITR dentro do intervalo descartado (FR-020) é feita no painel, em `apps/api/src/databases/restore.ts`, antes de enviar qualquer operação ao agente. | O painel já valida o horário contra a janela de retenção nesse módulo, e recusar antes garante que nenhum volume muda. O intervalo guardado é só o mais recente (v1). |
| D8 | As regras de alerta ficam em `evaluateBackup` (função pura) com entradas novas; o estado desconhecido (FR-013) usa `factsReportedAt`, e a carência (FR-014) usa a criação do banco e o primeiro backup. Os alertas continuam indo ao log. | Reaproveita `apps/api/src/databases/monitor.ts` e `jobs/backup-health.ts`; é o destino de alerta que a T069 já definiu. |
| D9 | O CI ganha um serviço de Postgres (`SCALIA_DB_URL` com banco `scalia_test`) e um job de integração com Podman e SeaweedFS com certificado descartável; a CA entra por `PGBACKREST_REPO1_STORAGE_CA_FILE`, sem mudar o renderizador. | O pedido do desenvolvedor: o CI cobre todas as features. Hoje os testes com banco são pulados no CI e os de VM nunca rodam. |

## Interfaces

| Kind | Name / route | Frame or contract | Auth (who may use it) | FRs |
|---|---|---|---|---|
| exec operation | `db.backupFacts` | [contracts/rpc.md](./contracts/rpc.md); lê os fatos de um banco da VM | só o agente-net da própria VM, pelo exec socket | FR-007, FR-008, FR-016 |
| RPC (agente para painel) | `agent.backupFacts` | [contracts/rpc.md](./contracts/rpc.md); um relatório por banco | agente da VM com certificado de cliente; o painel confere que o banco é da VM | FR-007 a FR-010, FR-013 |
| alert | `wal_dropped`, `backup_unknown` (novos); `backup_stale` e `wal_lag` (regra nova) | `apps/api/src/databases/monitor.ts` | log do painel (T069) | FR-011 a FR-014, FR-017, FR-018 |
| procedure | `database.restore` | recusa de horário dentro do intervalo descartado, com causa e correção | quem já pode restaurar | FR-020 |
| screen | tela do banco (web) | sem tela nova; o campo de último backup passa a ter valor | sem mudança | FR-007 |

## Modules

| Module | Reuse / new | Path | Notes (method used, or why nothing existing fits) |
|---|---|---|---|
| Configuração do pgBackRest | reuse + change | `apps/agent/src/exec/postgres.ts` (`renderPgbackrestConfig`) | recebe `cpus` e `queueMaxBytes` como valores; continua pura |
| Limite da fila | new | `apps/agent/src/exec/wal-queue.ts` | função pura `queueLimit(freeBytes)` com a faixa de 1 a 16 GiB; a leitura do espaço livre fica na borda |
| Passada de configuração na partida | reuse + change | `apps/agent/src/exec/database.ts` | reusa o gerador e `DATABASE_ROOT`; idempotente (D4) |
| Coleta dos fatos | new | `apps/agent/src/exec/database-facts.ts` | analisa `pgbackrest info` (JSON), `pg_stat_archiver` e o log; funções puras sobre fixtures, execução pelo `CommandRunner` |
| Operação `db.backupFacts` | reuse + change | `apps/agent/src/exec/agent-exec.ts`, `plan.ts`, `packages/contracts/src/agent-operations.ts` | entra na lista fechada de operações |
| Envio dos fatos | new, mesmo desenho | `apps/agent/src/net/backup-facts-push.ts` | espelha `metrics-push.ts` e reusa `clientLayer`, `RECONNECT`; um banco ilegível não derruba a rodada |
| Contrato do relatório | reuse + change | `packages/contracts/src/agent.ts` | schema `BackupFacts` e RPC `AgentBackupFactsRpc` ao lado de `AgentMetricsRpc`; único para os dois lados |
| Handler no painel | reuse + change | `apps/api/src/agent/rpc.ts` | mesmo padrão de `agent.metrics`: confere que o banco é da VM (FR-010) antes de gravar |
| Regras e gravação dos fatos | new | `apps/api/src/databases/backup-facts.ts`, `backup-facts-rows.ts` | `applyBackupFacts` (pura: último backup, intervalo de WAL) e o serviço `BackupFactsRows.record` (uma transação com a linha travada, só grava se o banco é da VM). Fora da porta `databases` do store porque o `DatabaseRecord` não tem a VM, como diz `database-rows.ts`; o `DatabaseRecord` só ganha campos de leitura para o monitor |
| Schema e migração | reuse + change | `apps/api/src/db/schema.ts`, `src/db/migrations/` | colunas novas em `managed_database`; migração reversível |
| Regras de alerta | reuse + change | `apps/api/src/databases/monitor.ts` | `evaluateBackup` com as regras FR-011 a FR-014, FR-017, FR-018 |
| Entrada do monitor | reuse + change | `apps/api/src/jobs/backup-health.ts` | lê os campos novos; carência pela criação do banco |
| Restore e intervalo | reuse + change | `apps/api/src/databases/restore.ts` | recusa o horário dentro do intervalo (D7) |
| Imagem do Postgres | reuse, talvez change | `images/postgres/Containerfile` | só se o diretório de fila `/var/spool/pgbackrest` não existir com dono `postgres`; confirmar na imagem |
| CI | reuse + change | `.github/workflows/ci.yml` | serviço de Postgres e job `pgbackrest-integration` (D9) |
| Documentos | reuse + change | `docs/debt.md`, `specs/001-foundation-mvp/gate-report.md`, `docs/operations/runbook-restore.md` | fecha as linhas de backup do débito; o gate registra o tempo real na Magalu |

## Project Structure

### Documentation (this feature)

```text
specs/005-database-backup-reliability/
├── spec.md
├── plan.md            # este arquivo
├── data-model.md      # colunas novas e migração
├── contracts/rpc.md   # db.backupFacts e agent.backupFacts
├── test-plan.md       # cada FR e SC para um teste que roda no CI
├── checklists/requirements.md
└── tasks.md           # /speckit-tasks, não criado aqui
```

### Source Code (repository root)

```text
packages/contracts/src/{agent.ts,agent-operations.ts}
apps/agent/src/exec/{postgres.ts,database.ts,database-facts.ts,wal-queue.ts,agent-exec.ts,plan.ts}
apps/agent/src/net/backup-facts-push.ts
apps/agent/src/main.ts
apps/api/src/agent/rpc.ts
apps/api/src/rpc/{store.ts,pg-store.ts}
apps/api/src/db/{schema.ts,migrations/}
apps/api/src/databases/{monitor.ts,restore.ts}
apps/api/src/jobs/backup-health.ts
images/postgres/Containerfile            # só se for preciso
.github/workflows/ci.yml
tests/integration/backup-reliability.test.ts
```

**Structure Decision**: o código novo entra em arquivos novos e pequenos; os arquivos acima do limite de 1000 linhas só recebem o que a porta pede.

## Riscos

- Os testes com banco nunca rodaram no CI. A verificação anterior (`specs/vm-firewall-ruleset/verification.md`) registrou 2 testes falhando com banco por um
  `snapshot.json` malformado da migração `20261128061500_replica_text_id`. A primeira tarefa roda a suíte com banco localmente e conserta o que estiver vermelho, antes de ligar o serviço no CI.
- O texto do aviso de descarte de WAL ainda não foi capturado (D6). Se o pgBackRest o mudar numa versão futura, o teste do job de integração falha, que é o aviso certo.
- O job com Podman depende do runner `ubuntu-latest` ter Podman e AppArmor. O teste da regressão do `gosu` é válido mesmo se o runner não reproduzir o travamento com a flag antiga: ele garante que as flags atuais não travam.
- Os tempos de SC-001 têm variância alta (um backup só com empacotamento levou de 23 s a 86 s). O CI não afirma tempo: afirma o número de objetos no repositório; o tempo é o portão manual na Magalu.
