# Test Plan: Confiabilidade do backup de bancos gerenciados

Regra do desenvolvedor para esta feature: **o CI cobre todas as features**. Cada FR e cada SC tem pelo menos um teste que **roda no CI**, e um teste
que só roda com `skipIf` ou só em VM não conta. O título de cada teste leva a etiqueta `@005-database-backup-reliability @FR-nnn` (ou `@SC-nnn`), como
o repositório faz, para o `beyond ai check` enxergar a cobertura.

## O que o CI roda, antes e depois

| Camada | Hoje no CI | Depois desta feature |
|---|---|---|
| A: testes sem serviço (`bun run test`) | roda | roda; é a maior parte da cobertura |
| B: testes com banco (`SCALIA_DB_URL`, banco `scalia_test`) | **pulados**: o CI não tem Postgres | roda: o `ci.yml` ganha um serviço de Postgres |
| C: pgBackRest de verdade (Podman, imagem `images/postgres`, S3 local) | não existe | roda no job novo `pgbackrest-integration` |
| D: VM da Magalu | nunca roda | continua manual: é o portão de tempo e de queda real, registrado no `gate-report.md` |

### Mudanças no `.github/workflows/ci.yml`

1. **Serviço de Postgres no job `ci`**, com a imagem fixada por digest, o banco `scalia_test` e `SCALIA_DB_URL` no ambiente. Antes de ligar, rodar a suíte com banco
   em local e consertar o que estiver vermelho (risco no plano: a verificação de 2026-11-29 registrou 2 falhas por um `snapshot.json` malformado).
2. **Job `pgbackrest-integration`** em `ubuntu-latest`: instala o Bun, constrói `images/postgres` com Buildah (como o `postgres-image.yml`), sobe um SeaweedFS
   (imagem fixada por digest) com certificado autoassinado descartável e a CA entregue por `PGBACKREST_REPO1_STORAGE_CA_FILE`, cria o bucket e roda, como root,
   `tests/integration/backup-reliability.test.ts` e `apps/agent/test/vm-database-restore.test.ts` com `SCALIA_VM_TESTS=1` e `SCALIA_CI_PODMAN=1`. Limite de 30 minutos.
   Os dois ficam pulados na execução padrão (`bun run test`), porque dependem dessas variáveis.

## Matriz: requisito para teste

Os nomes de arquivo são os do plano; a camada diz onde roda.

| Requisito | Teste que roda no CI | Camada | Além do CI |
|---|---|---|---|
| FR-001 | `apps/agent/test/postgres.test.ts`: a configuração gerada empacota em todo tipo de backup; `backup-reliability.test.ts`: após um backup completo, o repositório tem muito menos objetos que arquivos | A, C | |
| FR-002 | `postgres.test.ts`: a configuração não liga o backup por bloco | A | |
| FR-003 | `postgres.test.ts`: com 1, 2 e 8 vCPUs, o restore usa todas e o backup usa metade (mínimo 1); `backup-reliability.test.ts`: o comando de restore e o de backup registram esses valores | A, C | |
| FR-004 | `postgres.test.ts`: a mesma entrada gera o mesmo texto, sem ler a CPU | A | |
| FR-005 | `backup-reliability.test.ts`: um completo sem empacotamento e um incremental empacotado por cima restauram e passam na verificação | C | |
| FR-006 | `apps/agent/test/database-config-refresh.test.ts`: a passada de partida reescreve só o `pgbackrest.conf` e deixa unidade, volume e repositório; `backup-reliability.test.ts`: um banco com a configuração antiga (fixture) faz backup com a nova | A, C | |
| FR-007 | `apps/agent/test/database-facts.test.ts` (leitura do fim e do tipo do backup), `apps/api/test/backup-facts-rpc.test.ts` e `backup-facts-db.test.ts` (gravação) | A, B | |
| FR-008 | `database-facts.test.ts` (atraso, falhas e último arquivado), `apps/agent/test/backup-facts-push.test.ts` (um relatório por minuto, relógio de teste); `backup-reliability.test.ts` (valores reais durante uma queda) | A, C | |
| FR-009 | `packages/contracts/test/backup-facts.test.ts` (aceita e recusa) e `backup-facts-rpc.test.ts` (recusa sem gravar) | A | |
| FR-010 | `backup-facts-rpc.test.ts` (loja em memória) e `backup-facts-db.test.ts` (a checagem na própria instrução SQL) | A, B | |
| FR-011 | `apps/api/test/backup-monitor.test.ts`: backup mais velho que o RPO com WAL em dia não alerta; sem nenhum backup alerta | A | |
| FR-012 | `backup-monitor.test.ts`: atraso de 6 minutos gera `wal_lag` com o atraso na causa | A | |
| FR-013 | `backup-monitor.test.ts`: 3 minutos sem relatório geram o alerta de estado desconhecido e o último atraso não vale | A | |
| FR-014 | `backup-monitor.test.ts`: até 15 minutos sem o primeiro backup não há alerta de atraso nem de estado desconhecido; depois, há | A | |
| FR-015 | `apps/agent/test/wal-queue.test.ts` (1 GiB mínimo, 25%, 16 GiB máximo); `postgres.test.ts` (arquivamento assíncrono, fila e lote na configuração) | A | |
| FR-016 | `database-facts.test.ts` (aviso de descarte lido de uma fixture capturada na VM); `backup-reliability.test.ts` (acima do limite com o store parado, o banco aceita escritas e o aviso aparece) | A, C | |
| FR-017 | `backup-monitor.test.ts` (alerta enquanto o intervalo está aberto) e `backup-facts-db.test.ts` (abre o intervalo com o horário mais antigo) | A, B | |
| FR-018 | `backup-monitor.test.ts`, `backup-facts-db.test.ts` (um completo depois do descarte fecha o intervalo; um incremental não) e `backup-reliability.test.ts` (o completo real) | A, B, C | |
| FR-019 | `backup-reliability.test.ts`: abaixo do limite nada é descartado; com o store de volta, o WAL pendente chega em ordem, sem duplicar nem pular, e o atraso volta a 0 | C | |
| FR-020 | `apps/api/test/restore-gap.test.ts`: um horário dentro do intervalo é recusado antes de qualquer operação ao agente, com a causa e o horário a partir do qual é possível | A | |
| SC-001 | `backup-reliability.test.ts`: o número de objetos do repositório após um backup completo (substituto determinístico do tempo) | C | **Portão manual na Magalu**: mediana de 3 execuções, até 90 s e até 30 s, no `gate-report.md` |
| SC-002 | `backup-reliability.test.ts` (o mesmo cenário do FR-005, repetido sobre todos os backups do repositório) | C | |
| SC-003 | `backup-facts-db.test.ts`: depois de um backup, o painel mostra o horário em até 2 minutos com o relógio de teste e o agendamento real do monitor | B | |
| SC-004 | `backup-monitor.test.ts`: 10 avaliações seguidas sem `backup_stale` com o WAL em dia; 1 alerta por avaliação sem nenhum backup | A | |
| SC-005 | `backup-reliability.test.ts`: com o store parado e WAL acima do dobro do limite, o banco aceita escritas, `pg_wal` fica abaixo do limite mais um lote e os fatos mostram o descarte | C | **Portão manual na Magalu**: queda real com a saída bloqueada |
| SC-006 | `backup-reliability.test.ts` (backup completo depois do descarte, e um PITR para um horário posterior funciona) e `backup-facts-db.test.ts` (o alerta some em até 2 minutos) | B, C | |
| SC-007 | `backup-monitor.test.ts`: relatórios parados por 3 minutos geram o alerta na avaliação seguinte | A | |
| SC-008 (post-release) | sem teste de CI: é medida de produção (banco que parou por falta de espaço de WAL) | | monitoramento em produção |

Regressão do `gosu` sob AppArmor: o `vm-database-restore.test.ts` roda no job `pgbackrest-integration` (restore e troca de verdade, com as flags de produção), então
os dois bugs `database-nnp-apparmor` e `restore-nnp-apparmor` passam a ter um teste no CI, que falha se o `pitr.restore` travar.

## Fixtures

- `apps/agent/test/fixtures/backup/`: `pgbackrest-info.json` (completo, diferencial e incremental), `pg-stat-archiver.txt`, `postgres-log-drop.txt`. A primeira tarefa as captura de um
  banco real na VM da Magalu (o texto do aviso de descarte não está na documentação), e os testes da camada A leem esses arquivos.
- O arquivo de configuração antigo do FR-006 é a saída do renderizador atual, congelada como fixture antes da mudança.

## Ordem de entrega

1. Suíte com banco verde em local, e o serviço de Postgres no CI (camada B).
2. Fixtures reais da VM e o contrato dos fatos (camadas A).
3. História 1: configuração e passada de partida; depois o job `pgbackrest-integration` com os cenários do FR-005 e do SC-001.
4. História 2: coleta, envio, gravação e as regras de alerta.
5. História 3: fila, descarte, intervalo, recusa do restore, e os cenários de queda do store no job.
6. Portão manual na Magalu (tempo e queda real) e atualização do `gate-report.md` e do `docs/debt.md`.
