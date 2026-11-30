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
| Restore PITR | pendente nesta VM | T068 provou o PITR pelo agente na VM OrbStack `scalia-spike` (`apps/agent/test/vm-database-restore.test.ts`: 100 de 150 linhas no ponto entre os lotes, troca e descarte); nesta VM não rodou, porque o S3 do cluster HA está na rede do OrbStack, fora do alcance dela, e um bucket público precisa de credencial criada pelo dono da conta |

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
