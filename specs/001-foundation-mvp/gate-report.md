# Portão da fase 1 (T089)

VM de teste Magalu `scalia-test-vm-neb` (br-ne1, x86_64, Ubuntu 24.04, Podman 4.9.3, gVisor). Janela de 24 h com o painel
desligado: de 2026-11-29T01:13Z a 2026-11-30T01:13Z.

## Resultado

| Critério | Resultado | Evidência |
|---|---|---|
| 3 apps internos no ar 24 h com o painel desligado | passou | 133 rodadas a cada 10 min: 130 com as três réplicas em 200, 3 com uma réplica em 000 (07:06, 18:48, 20:58) |
| Unidades do host ativas e tabela nftables presente | passou | 133 de 133 rodadas: luks, nftables, agent-exec, agent-net e caddy ativos; `inet scalia` presente |
| Nenhum reinício inesperado | passou | boot igual em todas as rodadas (2026-11-29T01:13:26) |
| Reboot sem painel | passou | 2026-11-30T01:59Z: túnel do painel derrubado, reboot; boot 01:59:19, réplica nova em 200 em 01:59:27, nftables, agent-exec, agent-net e a tabela de volta |
| Instalação atual do agente na VM e deploy pelo painel HA | passou | `install.sh` (pacote atual, `--vault file`, `--signing-key`), registro no painel HA do OrbStack por túnel, deploy `gate/prod/site` concluído em `done` |
| Restore PITR | passou | 2026-11-30, na VM `scalia-test-vm-neb` recriada (Ubuntu 24.04, AppArmor ativo, Podman 4.9.3), contra o bucket real da Magalu Object Storage (br-ne1): `apps/agent/test/vm-database-restore.test.ts`, 1 teste, 5 asserções. Ponto entre os lotes: 100 de 150 linhas na cópia, o original segue com 150; `pitr.switch` deixa 100; um segundo restore é descartado e o volume some |

## Restore PITR na VM Magalu (2026-11-30)

A VM da janela de 24 h foi apagada e recriada com a mesma configuração (Ubuntu 24.04, BV2-4-20, br-ne1-b), então as linhas acima da
janela, do reboot e da instalação valem para a instância anterior; o PITR rodou na nova. Ele rodou pelas operações do agente na VM, como
root, não pelo fluxo do painel (`database.restore`), que ainda não tem driver de restore (`docs/debt.md`).

| Passo | Tempo |
|---|---|
| `db.create` (stanza, WAL, primeiro backup full) | 4 min 53 s |
| `pitr.restore` | 3 min 30 s, mais 3 min no segundo restore |
| `pitr.switch` (cópia vira o banco, backup full) | 5 min 28 s |

O tempo vem de um objeto S3 por arquivo (970 arquivos num banco novo) e de um processo só, sem `repo1-bundle` nem `process-max`; está
em `docs/debt.md`. O teste precisou de `SCALIA_VM_TEST_TIMEOUT_MS` (30 min); o padrão de 600 s serve só para um S3 local.

## Confiabilidade do backup (spec 005-database-backup-reliability, 2026-11-30)

Medido na `scalia-test-vm-neb` (2 vCPUs, Ubuntu 24.04, AppArmor ativo, Podman 4.9.3) contra o **bucket real da Magalu** (br-ne1), pela
configuração que o próprio agente gera (empacotamento ligado, `process-max` 1 no backup e 2 no restore, arquivamento assíncrono com fila de
3388 MiB). Banco de 190 MB, três execuções de cada:

| | Antes (config sem empacotamento) | Depois | Meta (SC-001) |
|---|---|---|---|
| Backup completo | 319 s | 74,6 s, 34,5 s, 33,9 s: mediana **34,5 s** | até 90 s |
| Restore completo | 158 s | 2,1 s, 6,4 s, 7,1 s: mediana **6,4 s** | até 30 s |

O primeiro backup é mais lento (74,6 s) e os outros dois ficam em 34 s: a variância do bucket é alta, e a meta tem folga sobre ela.

As cinco cenas de `tests/integration/backup-reliability.test.ts` e o `vm-database-restore.test.ts` (PITR completo, 84 s) passaram, na mesma VM, na
sequência exata do job `pgbackrest-integration` (`tests/integration/support/pgbackrest-env.sh`), contra um SeaweedFS local: bundle (a contagem de
objetos do repositório é uma fração da de arquivos), `process-max` nos comandos reais, banco com a config antiga que adota a nova sem ser recriado e
cujos backups antigos e novos restauram e passam no `verify`, queda do store abaixo do limite (nada descartado, o WAL chega em ordem e o atraso volta a
zero) e acima do limite (o banco segue gravável, a fila fica limitada, o descarte aparece nos fatos e um backup completo depois restaura o PITR).
Não repeti a **queda real** (saída para o bucket da Magalu bloqueada): as cenas de queda rodaram contra o store local, no mesmo kernel e com AppArmor.

O teste contra um Postgres e um pgBackRest de verdade achou cinco defeitos que os testes unitários não podiam ver, todos corrigidos:
a coluna `modification` de `pg_ls_archive_statusdir()` (o atraso do WAL nunca seria lido); o WAL arquivado antes do `stanza-create`, que deixava o
primeiro backup esperar 60 s e falhar com `[082]` (o `db.create` agora força um segmento novo para acordar o arquivador); o lock do arquivo do stanza que o
`archive-push` assíncrono segura e que fazia o `stanza-create` falhar com `[050]` contra um store remoto (agora repete enquanto o erro for esse); o
diretório de spool, que o usuário `postgres` não podia criar no volume (agora é o `/var/spool/pgbackrest` da imagem); e o `scalia-ci-s3`, que não voltava depois de
parado.

As 3 rodadas com uma réplica em 000 vêm das réplicas com o mesmo IP (10.96.0.35) deixadas por um teste anterior. O agente
atual recusa iniciar uma réplica num endereço em uso (bug `replica-duplicate-ip`, corrigido em 1f83121); a VM rodava o
agente antigo durante a janela.

Entre 23:49Z e 01:29Z o Mac que rodava o monitor dormiu, e essas rodadas faltam. A rodada final às 01:44Z mostrou o mesmo
boot, unidades ativas, tabela presente e as três réplicas em 200.

## Achados na instalação de fechamento

| Achado | Tratamento |
|---|---|
| `scalia vm list` não mostrava o nome que `vm get`, `cordon`, `drain` e `token --vm` pedem | bug `vm-list-hides-name`, corrigido |
| Nada levava a chave pública de assinatura da organização à VM: `/etc/scalia/trust` era preenchido à mão | `install.sh --signing-key` (spec `vm-trust-key`), obrigatório na primeira instalação |
| Réplicas de um registro anterior continuam rodando depois que a VM se registra de novo, e o push de métricas é recusado inteiro por elas | bug `orphan-replicas-after-reenroll` |
| `install.sh` pede um intervalo `containers` maior em `/etc/subuid` e `/etc/subgid` quando já existe um de 65536 | comportamento previsto; o intervalo foi trocado à mão, como a mensagem indica |
| Um serviço criado sem `--pids-limit` é aceito, e o deploy é recusado depois | comportamento previsto (spec 003, sem valor inferido); a recusa nomeia o campo |
| A imagem alpine de teste não tem `httpd` no BusyBox | o serviço do portão usa `nc`, como as réplicas antigas |
| A rota do Mac para a rede do OrbStack sumiu depois do sono | contornado com um encaminhador por `orb nc`; não é do Scalia |
