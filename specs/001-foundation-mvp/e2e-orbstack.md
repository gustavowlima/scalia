# Evidência end-to-end em várias máquinas (OrbStack)

Data: 29/11/2026. Branch `feat/foundation-mvp`. Tudo pela CLI real (`scalia`) contra o painel real, com agentes reais (binários
`agent-exec` e `agent-net` compilados do repositório) em máquinas OrbStack separadas.

## Topologia

| Máquina | Papel | Endereço | Malha (wg0) |
|---|---|---|---|
| scalia-ctl | painel + Postgres + proxy mTLS (Caddy) | 192.168.139.246 | — |
| scalia-w1 | worker (VM 0ce7a9a1) | 192.168.139.152 | 10.200.0.1 |
| scalia-w2 | worker (VM 098fd351) | 192.168.139.203 | 10.200.0.2 |
| scalia-edge | edge (VM 9fe7065d) | 192.168.139.132 | 10.200.0.3 |
| scalia-spike | infraestrutura de teste: registry TLS, S3 (SeaweedFS), Pebble (ACME) + challtestsrv (DNS), chave cosign | 192.168.139.108 | — |

Réplicas de app sob gVisor (`runsc`), banco sob `crun`, imagens verificadas por cosign (digest), cofre LUKS por VM.

## Diferenças do ambiente em relação à imagem bootc

As máquinas são clones Ubuntu, não a imagem bootc. O que a imagem traz e foi posto à mão, igual ao que a imagem faz:
usuário de sistema `caddy`; `tmpfiles.d/scalia-caddy.conf`; o gerador `lxc` do OrbStack desligado (ele injeta um drop-in
em todo serviço, e o agente recusa, corretamente, unidades de réplica com drop-in); `bootc` substituído por um script que
responde um digest fixo. A semelhança com a imagem não cobre SELinux nem bootc real (T006, T022–T026 seguem bloqueados).

## Cenários e resultado

Sonda de disponibilidade: um cliente em scalia-spike pede `https://app.scalia-e2e.test/` à borda a cada 0,5 s, com
timeout de 3 s.

| Cenário | Resultado | Pedidos (ok / falha) |
|---|---|---|
| `scalia init`, migrações, login por device flow com 2FA | ok | — |
| Registro de 3 VMs (cofre LUKS por VM), estado `ready` | ok | — |
| Malha WireGuard automática (pares, rotas; borda alcança os dois workers) | ok | — |
| Deploy v1 → v2 → v1 (2 réplicas, gVisor, cosign) | ok; após os fixes, 0 falhas | 75/0, 71/0 |
| Deploy de imagem ruim → rollback automático; a release anterior segue servindo | ok | 164/0 |
| Domínio próprio: TXT, verificação, emissão ACME (Pebble) e HTTPS na borda com o certificado emitido | ok (T083) | — |
| Cordon + drain de w2 → réplica recriada em w1, borda atualizada, w2 vazio (T074) | ok após os fixes | 70/0 |
| Manutenção liga/desliga em VM drenada; cordon → uncordon | ok | — |
| Deploy > 30 s pela CLI | ok após o fix | — |
| Painel desligado + reboot de w1 e depois de w2 | ok após o fix: réplicas e malha voltam sem painel | 237/4 |
| Banco gerenciado (ambiente preview, sem storage) + consumidor com `DATABASE_URL` | ok após os fixes: `consumer reached 10.96.0.34/32` | — |

As 4 falhas no reboot são de perda não planejada de VM: 2 por VM, no instante em que ela cai (o Caddy esperava 3 s de dial
antes de tentar o outro upstream). Corrigido no T042 com `dial_timeout` de 1 s; ver a segunda rodada abaixo.

## Segunda rodada (29/11/2026, tarde)

| Cenário | Resultado | Pedidos (ok / falha) |
|---|---|---|
| Borda reiniciada com o painel desligado (T061) | volta a servir em 19 s com a config e o certificado locais; a malha volta ~2 s depois do Caddy (503 nesses ~3 s) | 129 / 14, todas dentro da queda da única borda |
| Painel reiniciado com tráfego | nenhuma queda | 108 / 0 |
| Reboot de w1 e de w2, painel desligado, com `dial_timeout` de 1 s (T042) | 1 falha nos dois reboots (antes, 2 por VM) | 110 / 1 |
| `tests/integration/cluster-stability.test.ts` (T063): painel parado, reboot de um worker e da borda, app de volta no domínio | passou em 23 s | — |

Com uma borda só, o reboot dela é uma queda total do tráfego externo enquanto ela sobe; o requisito de disponibilidade
pede mais de uma borda por organização.

## Bugs encontrados e corrigidos (cada um com teste que falhava antes)

| Bug (`.specify/bugs/`) | Efeito observado | Commit |
|---|---|---|
| edge-caddy-first-config | primeira config de uma borda nova não subia o Caddy | a93b04e |
| edge-stale-upstreams | a borda roteava para réplicas paradas de releases antigas; timeouts no deploy | 98f6d60 |
| placement-stacks-replicas | as réplicas de uma release caíam todas no mesmo worker; capacidade de classes nomeadas contava 0 | d8fb050, 3d3b4bc |
| drain-stopped-replicas | todo drain era recusado ("has no release recorded") | 293d575 |
| drain-cross-org-target | o drain escolhia VM de outra organização como destino | 293d575 |
| drain-non-worker-target | o drain moveu a réplica para a VM de borda | 8d728d6 |
| deploy-promotion-interrupted | deploy > 30 s: CLI dava timeout e a release ficava `deploying` com a operação `done` | 8aa9d4e |
| replica-stop-keeps-unit | réplicas paradas voltariam no reboot, com IP reutilizado por réplica viva | ec5940d |
| mesh-lost-on-reboot | VM reiniciada sem painel saía da malha; borda respondia 503 | 1607dc0 |
| exec-mount-namespace | todo `db.create` falhava na prontidão (`podman exec` sem ver o container) | 1d87006 |
| secrets-unreadable-userns | réplica não-root não lia os próprios segredos (inclusive `DATABASE_URL`) | 1d87006 |
| deploy-failure-cause | CLI sempre culpava o health check num rollback | d35ab0e |
| domain-txt-value | CLI mostrava a linha inteira do registro como valor do TXT | 14f419c |
| preview-backup-alert | alerta de backup a cada minuto para banco preview sem storage | 4b28734 |

Suíte da API contra Postgres (`scalia_test`) depois de tudo: 729 pass, 0 fail.

## O que não foi coberto aqui

- PITR pelo agente nas máquinas OrbStack: o certificado do S3 de teste só vale para o IP interno do spike. O PITR foi
  validado na VM `scalia-spike` (T068); na VM de teste Magalu ficou pendente no portão T089 (ver gate-report.md).
- `database.delete` só apaga a linha; a instância segue na VM (registrado em `docs/debt.md`: falta decidir o destino dos
  dados).
- O vínculo consumidor ↔ banco foi gravado direto no banco do painel (a CLI não tem esse comando; a web tem), e o ambiente
  `pr-1` foi marcado `preview` direto no banco (a CLI não cria ambiente preview).

## `db delete` (spec database-delete, 29/11/2026)

- `scalia db delete` de um banco em w1: o banco passa por `deleting` e some do painel em poucos segundos. Em w1 não
  sobra nada: nem container, nem unidade Quadlet, nem volume, nem diretório do pgBackRest, nem segredos. O endereço saiu
  do firewall da VM.
- Depois de um reboot de w1, os segredos do banco apagado não voltam (a entrada saiu do índice selado).
- Um banco novo ficou `ready` em seguida. O scheduler o colocou em w2; a reutilização do endereço liberado em w1 não foi
  exercitada. Deletado também, w2 ficou limpo do mesmo jeito.
- Sobra de teste: as pastas de segredos dos dois bancos limpos à mão antes desta funcionalidade continuam no índice selado
  de w1 e voltam a cada boot. Não há linha no painel para elas.

## Novo registro de VM (spec vm-reenroll, 29/11/2026)

- `scalia vm token --vm vm-098fd351` emitiu um token preso à VM de w2. Com o certificado de w2 trocado por um ilegível
  (o mesmo caminho de um certificado vencido; o relógio do OrbStack não pode ser adiantado) e o token no ambiente, o
  agent-net se registrou de novo com o **mesmo id**. A VM manteve nome, bloco 1 e endereço de malha 10.200.0.2.
- O link voltou 10 s depois do novo registro, sem reiniciar o agent-net, depois do fix link-stale-identity. Antes, o
  link, os logs e as métricas seguiam com o certificado lido no início do processo, e o mesmo valia para a renovação comum.

## Subdomínio automático (spec auto-subdomain, T043, 29/11/2026)

- Painel com `SCALIA_BASE_DOMAIN=apps.scalia-e2e.test` e o adaptador do Cloudflare apontado para um substituto da API v4
  (`SCALIA_CLOUDFLARE_API`), que grava os TXT no challtestsrv, o DNS que o Pebble consulta. O coringa
  `*.apps.scalia-e2e.test` foi emitido via DNS-01 com a conta ACME do painel, instalado na borda e guardado selado.
- Um deploy de `web/production/api` (exposto) criou o domínio `auto` `api-production-web.apps.scalia-e2e.test`. A borda
  responde nele com HTTP 200 e o certificado de SAN `DNS:*.apps.scalia-e2e.test`, emitido pelo Pebble.
- Três bugs achados e corrigidos no caminho: autorização ACME já válida respondida de novo (afetava também a renovação de
  domínio próprio); versão em milissegundos numa coluna `integer`; e token ilegível derrubando o painel na partida.
- Não exercitado: a API real do Cloudflare. A credencial do `cloudflared` na máquina foi recusada pelo classificador de
  segurança. O teste `tests/integration/cloudflare-dns.test.ts` roda com um token em arquivo e uma zona.

## Hosts agnósticos ao sistema operacional (spec os-agnostic-hosts, 29/11/2026)

`packaging/agent/install.sh` instalou o agente em duas máquinas novas e migrou a borda:

| Máquina | Sistema | Podman | Resultado |
|---|---|---|---|
| scalia-w3 | Ubuntu 24.04 | 4.9.3 | registro, cofre `file`, `ready`, malha; réplica recusada pelo Podman 4.9 (abaixo) |
| scalia-w4 | Debian 13 | 5.4.2 | registro na primeira tentativa, `ready`, réplica do release 22 servindo pela borda |
| scalia-edge | Ubuntu 26.04 | 5.7.0 | migrada das unidades antigas para `install.sh --edge`: Caddy como serviço Quadlet |

- `agent-net` roda como contêiner Quadlet: uid 989, só `CAP_NET_BIND_SERVICE`, raiz somente leitura. `agent-exec` segue como
  binário no host. `scalia vm list` mostra `ubuntu 24.04, kernel ...` e `debian 13, kernel ...`.
- Atualização com `install.sh` de novo: a identidade da VM ficou (mesmo `vmId`), a escolha do cofre ficou, o token usado saiu do
  `agent.env`, e `agent-exec` reiniciou no binário novo.
- Deploy de `web/production/api` com a réplica no w4 e o Caddy em Quadlet na borda: `Done`, 1 timeout de 3 s no primeiro pedido
  da sonda, antes do passo de tráfego, e 0 falhas no resto (~160 pedidos); sonda parada depois: 56/56.
- Achado e corrigido (cada um com teste que falhava antes): `vault-failed-provision-leftover`,
  `vault-volume-closed-after-provision`, `contact-overwrites-ready`, `agent-units-listed-as-replicas`,
  `refused-start-leaves-unit` (`.specify/bugs/`). Também no instalador: escolha do cofre (`--vault`), cosign e as faixas
  `containers` do `/etc/subuid` na verificação e na instalação, reinício do `agent-exec` na atualização, o diretório do Caddy
  dono root, e a mensagem `[object Object]` do envio de métricas.
- Podman 4.9 (Ubuntu 24.04): uma réplica iniciada pelo systemd era recusada (`the container needs a user namespace with size
  67278 that is bigger than the maximum value allowed with userns=auto 65536`). Corrigido com `UserNS=auto:size=65536` nas
  unidades de réplica e de banco (bug `podman4-userns-systemd`): deploy com uma réplica no w3 (Podman 4.9) e outra no w2
  (Podman 5.7), 143/143 pedidos OK durante o rollout. Com o tamanho explícito, a faixa `containers` precisa caber várias
  réplicas: `install.sh --check` recusa uma faixa já configurada com menos de 4194304 ids.
- Ambiente (não é produto): o gVisor copiado precisa dos auxiliares de `/usr/bin/gvisor-bin`, e o gerador `lxc` do OrbStack põe
  um drop-in em todo serviço, que o agente recusa com razão. Os dois foram resolvidos à mão nas máquinas novas.

## Plano de controle em alta disponibilidade (specs control-install e registry-pull, 29/11/2026)

Três máquinas novas Ubuntu 26.04 (scalia-c1, scalia-c2, scalia-wit), instaladas só com `packaging/control/bundle.sh`,
`build-panel.sh` e `install.sh`:

- etcd com três membros (mTLS) saudável; Patroni elegeu c1 e c2 replica por streaming (lag 0). `scalia init` rodou em c1 com
  os binários dos passos (`SCALIA_INIT_STEPS_DIR`); KEK e CA dos agentes copiados para c2; os dois painéis com `/health` 200.
- Login de administrador (2FA) e `scalia login` pela CLI pelo proxy de c2; um agente (w3, Ubuntu 24.04) registrou pelo proxy de
  c1 e ficou `ready`.
- Failover: c1 desligada às 17:13:11; c2 virou líder às 17:13:40 (~29 s). Leitura (`vm list`) e escrita (`vm token`) pelo painel
  de c2. c1 religada voltou como réplica por streaming (lag 0), com todos os serviços ativos.
- Zot com S3 (SeaweedFS de teste): push do CI com o certificado `ci-push` pelo proxy de c1; a mesma imagem servida pelo proxy de
  c2 (bucket compartilhado); cliente sem certificado recusado no handshake. A VM w3 (`--registry-host`) puxou a imagem com o
  próprio certificado: chave em `/run/scalia/registry` (tmpfs, 0600), `/etc/containers/certs.d` só com links.
- Achado e corrigido no caminho: Patroni (Python 3.13) exige Authority Key Identifier nos certificados; o gateway HTTP do etcd
  usa o certificado de servidor como cliente (`clientAuth`); `python3-etcd` (não `python3-etcd3`); Zot recusa dedupe com S3 sem
  cache remoto; o binário do Caddy tem capability de arquivo (`NET_BIND_SERVICE` precisa ficar no conjunto); o roteador HAProxy
  não checava os servidores (faltava `check`) e mandava conexões à réplica, achado graças ao log de requisições com falha do
  painel (bug `silent-http-500`); o painel passou a querer (não exigir) o passo de migração.
- Ambiente: o host ficou sem memória com onze máquinas e um Zot em laço de reinício; w3 foi parada enquanto isso.

## Um painel ativo por vez e métricas nos dois nós (specs panel-leader e metrics-two-nodes, 29/11/2026)

- Achado ao validar o plano de controle: com os dois painéis ativos, um deploy pedido pelo painel de c2 nunca chegava à VM ligada
  ao painel de c1 (o hub de agentes fica na memória de cada processo), e o trabalho de fundo rodaria duas vezes.
- Agora só serve o painel que tem um lock consultivo do Postgres; o outro espera sem escutar. Cada proxy encaminha para o painel
  ativo pelo site interno mTLS do nó (`CN=panel-peer`). Deploy pelo proxy de c2 com o agente ligado pelo de c1: `Done`. Painel ativo
  parado às 18:34:52; o outro serviu às 18:35:14 (~22 s), pelo mesmo endereço.
- Achados no caminho: a checagem do lock precisava de tempo limite (uma sessão cujo servidor caiu ficava pendurada atrás do
  roteador); perder o lock encerra o processo na hora (a parada normal esperava as conexões abertas e o painel seguia servindo);
  o `install.sh` reiniciava o Patroni a cada execução e provocava um switchover (agora recarrega); as checagens de saúde do proxy
  precisavam do Host do site interno.
- VictoriaMetrics em `BIND_IP:8428` com autenticação básica; o painel grava nos dois nós e lê do primeiro que responder. As séries
  da réplica de w3 estão nos dois nós.
- Ajuste no bundle de e2e: os certificados `panel-peer` e o `VICTORIA_PASSWORD` foram acrescentados ao bundle já existente (um
  bundle novo os traz).
