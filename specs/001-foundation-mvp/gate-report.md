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
