# Spike results (Fase 1)

Ambiente: OrbStack, máquina `scalia-spike` (Ubuntu 26.04, arm64, kernel 7.2, cgroup v2).
Versões: Podman 5.7.0, crun 1.21, runsc release-20261123.1 (repositório apt oficial do gVisor).

## Sem KVM

- `/dev/kvm` ausente e CPU sem `vmx`/`svm`. O nível `microvm` (Kata/libkrun) **não pode ser validado nesta máquina**. Precisa de um host com KVM.

## D1 — gVisor sob Podman (ADR-020)

| Teste | Resultado |
|---|---|
| `podman run --runtime runsc` | OK (kernel reporta gVisor) |
| `--cap-drop=ALL`, `no-new-privileges`, `--read-only`, `--tmpfs /tmp` | OK: CapEff zero, escrita na raiz negada |
| `--userns=auto` com **runc** | OK: raiz do container mapeada para UID 100000 no host |
| `--userns=auto` com **runsc** | **FALHA SILENCIOSA**: mapa de UID identidade (`0 0 4294967295`) |

**Consequência:** sob gVisor, `UserNS=auto` não se aplica. A raiz do container é a raiz do host no mapa de UID. O isolamento de kernel do gVisor continua valendo, mas uma fuga do sandbox dá root no host. A ADR-020 precisa ser revisada: a afirmação "root do container não vale nada fora dele" só vale para runc.

Opções a decidir:
1. Aceitar e documentar: sandbox com raiz mapeada no host (menor garantia).
2. Usar runc com `UserNS=auto` para cargas confiáveis e runsc para cargas de terceiros, com o risco de fuga de kernel só no runc.
3. Investigar `runsc --rootless` com Podman (pesquisa anterior: não suportado com `create` e Netstack).

Pendente: Quadlet com runsc (unidade gerada por `apps/agent/src/exec/quadlet.ts`), bridge por projeto com MTU 1380, regras nftables por conjunto.

## Decisões tomadas após o spike (padrão seguro, para revisão)

- **Processo não-root no container (`User=`, UID padrão 10000).** Como o `UserNS=auto` não se aplica sob runsc, a raiz do container seria a raiz do host. A unidade Quadlet agora exige um UID não-root, e capacidades zeradas continuam. Uma fuga do sandbox cai num UID comum no host. Revisar quando houver alternativa com user namespace funcionando sob gVisor.
- **AAD no envelope.** Cada versão de segredo é selada com `binding#vN` (escopo, nome e versão) como dados autenticados. Um ciphertext movido para outro segredo ou versão falha na autenticação.
- **Retry no sink de auditoria.** O sink tenta a gravação três vezes com backoff antes de desistir. Risco residual: se as três tentativas falharem, o `signed()` do evlog engole o erro e a cadeia fica com lacuna. Mitigação futura: fila durável antes da cadeia.
- **`@scalia/domain` ligado ao `apps/api`.** Motor de deploy e máquina de estados usam a mesma fonte do domínio.

## Spike D1/D2 (27/11/2026, OrbStack scalia-spike)

Imagem: `docker.io/library/alpine@sha256:45e09956dc667c5eff3583c9d94830261fb1ca0be10a0a7db36266edf5de9e1d` (arm64, digest de `podman image inspect`). Units e ruleset gerados no host com `bun run`, importando `apps/agent/src/exec/quadlet.ts` e `apps/api/src/network/policy.ts` por caminho absoluto (`@scalia/domain` resolveu sem ajuste). Script e saídas em `/private/tmp/claude-501/-Volumes-Gustavo-SSD-dev-scalia/71b8fe0f-878a-4508-a5fe-f4d74f404e4c/scratchpad/spike/`.

| Passo | Resultado |
|---|---|
| 1. Quadlet com runsc, unit gerada como está | FALHA: container sai com código 0 e entra em loop de reinício |
| 1. Quadlet com `Exec=sleep 86400` acrescentado à mão | OK: `active (running)`, `NRestarts=0`, runsc, UID 10000, CapEff zero, raiz somente leitura |
| 2. Redes por projeto, IPs da spec | FALHA: IPs literais fora da sub-rede. Usados IPs consistentes com o IPAM |
| 2. Isolamento A↔B com regras nftables | OK: ambas as direções bloqueadas, A alcança o próprio gateway |
| 2. Isolamento A↔B sem regras nftables | FALHA (esperado): A e B se alcançam, o netavark não isola redes |
| 3. `nft -c -f` e `nft -f` | OK: ruleset aceito, política `drop` presente |
| 3. Metadata 169.254.169.254 | Parcial: pacotes chegam à cadeia `forward` (contador), mas o teste não prova o drop |
| 4. MTU 1420 com DF entre containers do mesmo projeto | Passou, mas não é evidência: runsc não aplica DF (ver abaixo) |
| 5. Limpeza | OK |

### 1. Quadlet com runsc

- Unit gerada sem alteração: **falhou**. O container roda `/bin/sh` sem entrada, sai com código 0 em segundos, e o systemd reinicia (`Restart=always`). Journal: `replica-a.service: Deactivated successfully` seguido de `Scheduled restart job, restart counter is at 2`. Causa: `renderReplicaUnit` não tem campo de comando (`Exec=`); a imagem precisa de processo de longa duração ou o gerador precisa de um campo para isso.
- Com `Exec=sleep 86400` acrescentado à mão, após `PidsLimit=`: **passou**. `systemctl show`: `ActiveState=active`, `SubState=running`, `NRestarts=0`.
- Verificação no container (`podman exec`): `uname -r` retorna `4.19.0-gvisor`; `id -u` retorna `10000`; `CapEff` e `CapBnd` são `0000000000000000`; `/` está montado como `none / 9p ro`; `touch /etc/x` retorna `Permission denied`; `/tmp` (tmpfs) aceita escrita.
- `podman inspect` mostra `NoNewPrivileges`, `CapDrop` com 11 capacidades, `PidsLimit=64`, `Memory=134217728`, `User=10000`, `ReadonlyRootfs=true`. Mostra também `UsernsMode=private`, não investigado aqui (o spike anterior já cobriu o mapa de UID).
- Não testado: microVM (sem KVM).

### 2. Redes por projeto e IPs

- Subnets e IPs literais do pedido **falharam**: `podman run --network proj-a-prod --ip 10.96.4.34` retorna `Error: requested static ip 10.96.4.34 not in any subnet on network proj-a-prod`. Para B: `Error: requested static ip 10.96.4.66 not in any subnet on network proj-b-prod`. Motivo: 10.96.4.34 pertence a 10.96.4.32/27 e 10.96.4.66 pertence a 10.96.4.64/27.
- Pelo IPAM (`apps/api/src/network/ipam.ts`), o índice 2 de cada /27 é o primeiro IP de réplica (`replicaIp(..., 2)`). Usado: A = `10.96.4.2` em `10.96.4.0/27`; B = `10.96.4.34` em `10.96.4.32/27`.
- Redes criadas: `proj-a-prod` 10.96.4.0/27, gateway 10.96.4.1; `proj-b-prod` 10.96.4.32/27, gateway 10.96.4.33; ambas com `--disable-dns`. MTU do bridge: 1500 (padrão, sem `-o mtu`).
- Sem nftables, `nc -w 3 -z 10.96.4.34 8080` a partir de A retornou rc=0 (B com listener na 8080), e o inverso também. **Netavark não isola as redes**: a cadeia `NETAVARK-ISOLATION-1` está vazia.
- Com as regras nftables aplicadas: A→B rc=1, B→A rc=1 (**passou**). A→gateway próprio (`10.96.4.1:8081`, com listener no host): `ok`, rc=0 (**passou**). O teste de gateway sem listener foi inconclusivo: busybox `nc` retorna rc=1 tanto para recusa quanto para timeout.
- Não testado: dois containers do mesmo projeto com réplicas reais (só há uma réplica por projeto). Usei um probe com `NET_RAW`, incluído temporariamente no set `proj_a`.

### 3. nftables

- `nft -c -f` rc=0 e `nft -f` rc=0. `nft list table inet scalia` mostra `policy drop`. Sets: `proj_a = {10.96.4.2}`, `proj_b = {10.96.4.34}`.
- Metadata: `wget -T 3 http://169.254.169.254/` retorna `wget: download timed out` (rc=1). Um contador inserido antes da regra de drop registrou 3 pacotes (`ip daddr 169.254.169.254 counter packets 3 bytes 180`). Sem baseline com resposta, não dá para distinguir drop de encaminhamento para a internet: o teste prova só que o pacote alcança a cadeia.
- **Política padrão não é efetiva**: a última regra `accept` deixa passar qualquer destino fora dos blocos privados. Na prática, o tráfego para a internet pública é permitido. Lido no ruleset, não testado com tráfego externo.
- Netavark: `table inet netavark` coexiste sem conflito observado. Sua cadeia FORWARD tem `policy accept`, com `ip saddr 10.96.4.0/27 accept` e `ISOLATION-1` vazio. A tabela `scalia` continua bloqueando A↔B, porque cada cadeia base é avaliada separadamente. Membros fora do set também são bloqueados na mesma rede: o probe `10.96.4.3` (fora de `proj_a`) teve 100% de perda para `10.96.4.2`.
- Não testado: reinício do netavark e recriação das regras dele, persistência da tabela após reboot, e a ordem de aplicação em relação ao start das réplicas.

### 4. MTU

- Bridges `podman1` e `podman2`: MTU 1500.
- `ping -M do -s 1392` (pacote IP de 1420) entre probe e réplica em `proj-a-prod`: 0% de perda. Mas `-s 1472` e `-s 1473` (DF) também passam, então o runsc não aplica DF neste caminho. O resultado de 1420 não serve como evidência de MTU.
- Rede de teste `mtu-probe` com `-o mtu=1380`, sob runsc: `eth0` mostra `mtu 1380`, mas `-M do -s 8000` passa com 0% de perda. **O runsc não aplica MTU nem DF.**
- Controle com crun (netstack do kernel) na mesma rede de 1380: `-M do -s 1352` (pacote de 1380) passa; `-M do -s 1392` (pacote de 1420) retorna `2 packets transmitted, 0 received, +2 errors, 100% packet loss`; `-s 1472` e `-s 8000` falham da mesma forma. O crun recusa localmente com EMSGSIZE.
- busybox `ping` não tem `-M`. Instalei `iputils` com `apk` nos probes (funcionou, então a VM tem acesso à internet).

### Não executado ou não verificado

- microVM (Kata, libkrun): sem KVM.
- Drop do metadata contra um servidor real do outro lado (só o contador).
- Tráfego externo com a política padrão; verificado apenas pela leitura do ruleset.
- Ping de réplicas: as réplicas têm `DropCapability=ALL` (sem `NET_RAW`). Não testado se health check por ICMP funciona; provavelmente não funciona.
- Dois containers reais do mesmo projeto (usei probe com `NET_RAW`).
- `--internal` e DNS: não testados.
- Persistência após reboot e reinício do netavark.

### Implicações para o plano

1. **Gerador sem comando.** `ReplicaSpec` precisa de `command` (ou a imagem precisa ter entrypoint de longa duração), senão a réplica entra em loop de reinício. Decidir antes da D3.
2. **IPs da spec inconsistentes com o IPAM.** 10.96.4.34 não está em 10.96.4.0/27 e 10.96.4.66 não está em 10.96.4.32/27. Corrigir a spec ou o exemplo; `network.test.ts` já usa o índice 2 corretamente.
3. **Política padrão.** A `policy drop` com `accept` final não bloqueia internet. Decidir: egress aberto por padrão (provável, para o cliente acessar bancos e APIs) ou regra explícita de saída. Testar o drop do metadata com servidor do outro lado.
4. **Isolamento depende só do nftables.** O netavark não isola redes. Se o `nft -f` não rodar antes do start das réplicas, A↔B fica aberto. Garantir a ordem no agente.
5. **MTU 1380 não é garantido sob runsc.** Sem DF e sem aplicação de MTU, pacotes maiores passam pelo bridge. Decidir se o agente deve fixar MSS/MTU dentro do guest ou se o risco é aceito. Aberto.

### Verificação após o spike (gerador corrigido)

- A unidade gerada por `renderReplicaUnit` agora inclui `Exec=` com o comando declarado. Na VM: sobe e permanece ativa, roda como UID 10000, `CapEff` zero, kernel gVisor. Usada imagem fixada por digest (`sha256:45e0…`).
- Falhas do spike ainda abertas: IPs literais precisam estar dentro da sub-rede da rede Podman (erro de configuração do teste, não do gerador); bridges sem isolamento do netavark dependem do nftables; o `accept` final da cadeia permite saída pública por design (ADR-023), então o drop do endereço de metadados ainda não foi provado; MTU sob runsc não é aplicado por DF (crun aplica).

## Spike D3 (Effect RPC sobre WebSocket)

Data: 27/11/2026. Ambiente: Bun 1.4.4 (macOS, arm64), `effect` 4.1.7 e `@effect/platform-bun` 4.1.7, versões iguais às do repositório. Código em `/private/tmp/claude-501/-Volumes-Gustavo-SSD-dev-scalia/71b8fe0f-878a-4508-a5fe-f4d74f404e4c/scratchpad/spike-d3/spike.ts` (fora do repositório). Documentação: Context7 (`/websites/effect_website_v4`) e leitura de `effect/dist/rpc/RpcClient.js` e `RpcServer.js`.

Montagem: `RpcServer.layerHttp` com protocolo WebSocket (`/rpc`, `RpcSerialization.layerJson`). Cliente: `RpcClient.layerProtocolSocket({ retryTransientErrors: true })` sobre `BunSocket.layerWebSocket`. Um proxy TCP em Bun fica na frente do servidor. `dropAll()` encerra os dois lados de todas as conexões: o servidor vê o socket fechar e o cliente vê a falha. Procedimentos: `Events({ fromSeq, total })` (stream de `{ seq, payload }`) e `Ping`.

| # | Teste | Resultado | Números observados |
|---|---|---|---|
| 1 | 1000 eventos em ordem | PASSA | 1000 recebidos, sequência 1..1000 sem falha de ordem, 120 ms |
| 2 | Queda do socket no meio do stream, sem retomada nossa | PASSA na reconexão, FALHA na entrega | Stream falha após 300 eventos com `SocketCloseError: 1006`. Eventos que estavam na fila do cliente se perdem. O protocolo reconecta sozinho em ~520 a 530 ms |
| 3 | Retomada: reenviar `fromSeq = lastAck + 1` após a queda | PASSA | 1000 eventos únicos e em ordem, nenhum perdido. 2 quedas (em 300 e em 650). Duplicados brutos no transporte: 0 de 1000. 14 tentativas: 2 falharam pela queda real, 11 falharam de imediato durante o backoff de reconexão e a última teve sucesso (ver abaixo) |
| 4 | Mecanismos built-in de reconexão e backpressure | PARCIAL (ver abaixo) | Reconexão sim. Retomada não. Backpressure sim, por chunk |
| 5a | Consumidor lento (2 ms por evento) | PASSA | Produtor no máximo 30 eventos à frente do consumidor. Produtor levou 2419 ms e consumidor 2496 ms |
| 5b | Comando durante stall de 1,5 s no stream | PASSA | Só 17 eventos emitidos durante o stall. `Ping` respondeu em 1 a 2 ms |

Comportamento observado:

- **Queda (teste 2):** a chamada em voo falha com `SocketCloseError: 1006`. Não há retomada nem fila de reenvio no cliente. Pelo código (`RpcClient.js`, `broadcastError`), toda chamada em voo recebe o erro.
- **Reconexão:** o `retryPolicy` padrão é `Schedule.min(exponential(500, 1.5), spaced(5000))`, sem limite de tentativas. Uma chamada feita durante o backoff falha na hora com `SocketCloseError: 1006`, em vez de esperar a reconexão. Isso explica as 11 falhas imediatas do teste 3. Quem chama precisa repetir.
- **Retomada (teste 3):** funciona porque o servidor do spike gera os eventos de forma determinística a partir de `fromSeq`. O painel só avança `lastAck` depois de processar o evento. Em produção o agente precisa de log durável; o spike não prova isso.
- **Backpressure:** o protocolo tem ack por chunk. O servidor espera o `Ack` de cada chunk antes de enviar o próximo. Os buffers são limitados (`streamBufferSize`, padrão 16, no cliente e no servidor). Por isso o produtor fica no máximo ~30 eventos à frente, e o stall não bloqueia comandos no mesmo socket.
- **Ack de aplicação:** não existe no protocolo. O `Ack` do RPC é de transporte.

O que o plano precisa adicionar (o que o Effect não cobre):

1. **Número de sequência por evento**, atribuído pelo agente, com log durável no agente e retenção maior que a janela de reconexão. Sem isso a retomada não existe.
2. **Procedimento de stream com `fromSeq`** (ou `afterSeq`). O painel guarda `lastAck` depois de processar, e não depois de receber. Ao receber, descarta `seq <= lastAck` como defesa contra reenvio.
3. **Retry da aplicação com backoff e limite explícito** em volta da chamada de stream. O protocolo não espera a reconexão para novas chamadas.
4. **Ack de aplicação** (procedimento `Ack(seq)` do painel para o agente), para o agente liberar o log. Não existe no Effect.
5. **Controle de fluxo:** usar o built-in (chunk ack e buffers de 16). Não é preciso implementar, mas o limite de 30 eventos de lead precisa aparecer no plano como premissa.
6. **Persistência do `lastAck` no painel** se o painel reiniciar. Fora do escopo deste spike.

Não testado: fallback HTTP long-polling; compatibilidade de versão entre painel e agente; TLS e proxy reverso (Caddy) na frente do WebSocket; reinício do servidor (só houve queda de conexão); mais de 1000 eventos; comando em voo durante a queda.

**Decisão para ADR-009:** o spike confirma o ADR-009 como aceito, com uma emenda. Effect RPC sobre WebSocket cobre reconexão e backpressure. Numeração, ack e retomada são código nosso sobre o protocolo. O HTTP long-polling não é necessário para o caminho principal segundo este spike. Mantê-lo como fallback só para ambientes que bloqueiem WebSocket, e validá-lo em spike próprio. Esta seção não altera o ADR. A emenda deve ser feita por quem mantém as ADRs.

## Spike D4 (Zot, cosign e mTLS)

Ambiente: OrbStack, máquina `scalia-spike` (Ubuntu 26.04, arm64), Podman 5.7.0 já instalado. Zot rodou como binário local, com storage em filesystem (sem S3, que fica para depois).

Versões:
- Zot **v2.1.23** (último release de `project-zot/zot`, publicado em 02/11/2026). Binário `zot-linux-arm64` do release oficial, sha256 conferido com `checksums.sha256.txt`. OCI distribution-spec 1.1.1.
- cosign **v3.1.6** (último release de `sigstore/cosign`, publicado em 25/11/2026, dois dias antes deste spike). Binário `cosign-linux-arm64` do release oficial, sha256 conferido com `cosign_checksums.txt`.

Pergunta: ADR-026 (Zot com backend filesystem, assinatura cosign como referrer verificável, mTLS que deixa só agentes com certificado puxar e só a CI empurrar).

Evidências em `/private/tmp/claude-501/-Volumes-Gustavo-SSD-dev-scalia/71b8fe0f-878a-4508-a5fe-f4d74f404e4c/scratchpad/spike-d4/` (scripts de PKI e testes, configs do Zot, índice de referrers, chave pública; chaves privadas ficaram só na VM e foram removidas).

| Passo | Resultado | Evidência resumida |
|---|---|---|
| 1. Zot com HTTPS (CA própria) e filesystem; push de imagem alpine via podman | **PASSOU** | `GET /v2/` com CA confiável: HTTP 200. Imagem `localhost/spike/app:1`, base `alpine:3.20`, digest `sha256:d235b94d…`, push concluído |
| 2. Assinatura cosign por digest, referrer e verify com chave pública | **PASSOU** | `cosign sign` rc=0. `GET /v2/spike/app/referrers/<digest>` retorna 1 manifesto (bundle Sigstore v0.3). Não surgiu tag legado `sha256-*.sig`. `cosign verify --key cosign.pub` rc=0. Com outra chave pública: rc=1 (`Found: 0, Expected 1`) |
| 3. mTLS: certificado da CA pode puxar; sem certificado e com certificado de outra CA são recusados | **PASSOU**, com ressalva no handshake | Agente (CN `vm-agent-01`): GET manifesto 200, `podman pull` rc=0, `cosign verify` rc=0. Sem certificado: GET manifesto, blob e `_catalog` retornam 401; `podman pull` rc=125 (`authentication required`); `cosign verify` rc=1 (401). Certificado de outra CA com o mesmo CN: `curl` recebe alerta TLS `unknown ca` (rc=56); `podman` (cliente Go) não envia certificado que não casa com a CA e recebe 401 |
| 4. Push só com certificado de push | **PASSOU** | Certificado `ci-push`: `podman push` rc=0. Certificado de agente (só leitura): `requested access to the resource is denied` ao subir o manifesto. Sem certificado e certificado de outra CA: recusados (falha no HEAD de blob, sem autorização). `cosign sign` com certificado de agente: rc=1 |
| 5. Limpeza | **OK** | Zot parado, imagens e `/root/spike-d4` removidos. Só `alpine:3.20` permaneceu (já existia). Nenhum pacote instalado |

### Detalhes que o plano precisa saber

1. **Zot não exige certificado no handshake.** `http.tls.cacert` liga o mTLS, mas `zot schema` não tem opção para cliente obrigatório. Um cliente sem certificado completa o TLS e é recusado pela autorização (401). A recusa depende de `accessControl` sem `anonymousPolicy` e com `defaultPolicy` vazia. "Exigir mTLS" aqui significa "só identidade autorizada passa", não "o handshake falha".
2. **Separação push/pull é por identidade (CN), não por CA.** `accessControl` dentro de `http` (não no topo do JSON, o Zot rejeita) com `ci-push: [read, create]` e `vm-agent-01: [read]`. A identidade vem do CN do certificado. Qualquer certificado emitido pela mesma CA com CN `ci-push` tem direito de push. Por isso quem emite certificado de CI precisa ser controlado.
3. **Certificado de outra CA com CN válido é recusado.** O CN sozinho não basta: a CA é que define a confiança.
4. **Flags do cosign v3.1.6:**
   - `--registry-referrers-mode oci-1-1` no `sign` exige `COSIGN_EXPERIMENTAL=1`. O `verify` não tem essa flag e achou a assinatura pelo referrer (não há tag `.sig`).
   - `--tlog-upload=false` é rejeitado quando há signing config. Funcionou com `--use-signing-config=false` (sem consultar TUF/Rekor públicos). Verify com `--insecure-ignore-tlog=true`.
   - Para falar com o Zot com mTLS: `--registry-cacert`, `--registry-client-cert`, `--registry-client-key`.

### Decisão para ADR-026

**ADR-026 confirmado com duas ressalvas.** Os três pontos funcionaram com Zot v2.1.23 e cosign v3.1.6:

- (a) Filesystem: confirmado. S3 não testado.
- (b) Referrers: confirmado. Assinatura é encontrada e verificada pelo referrer.
- (c) mTLS: confirmado para pull e push por identidade de certificado. Ressalvas:
  - O Zot não recusa no handshake. Se o requisito for o handshake recusar cliente sem certificado, o plano precisa de um proxy TLS na frente (por exemplo nginx com `ssl_verify_client on`). **Essa alternativa não foi testada nesta spike.**
  - O plano precisa controlar quem emite certificado com CN `ci-push` (e o CN de cada VM agent), porque o CN é a identidade usada na autorização.

O plano deve decidir: (i) aceitar a recusa em HTTP 401 como controle, com anonymous/default policy vazias, ou (ii) adicionar proxy TLS. Também deve definir o processo de emissão e revogação de certificados (não testado: CRL/OCSP, expiração, rotação).

Não testado nesta spike: backend S3; `cosign sign` usando o certificado `ci-push` (só o push por podman foi testado com ele); revogação e expiração de certificado; proxy TLS como alternativa; assinatura keyless e Rekor.

## Spike D4b (proxy com verificação de certificado de cliente na frente do Zot)

Ambiente: OrbStack, máquina `scalia-spike` (Ubuntu 26.04, arm64), Podman 5.7.0 (já presente desde o D4). Zot e Caddy rodaram como binários locais em `/root/spike-d4b`, removido na limpeza. Chaves ficaram só na VM. Nenhum pacote foi instalado.

Pergunta: um proxy TLS na frente do Zot consegue exigir e verificar certificado de cliente no handshake, de modo que conexão sem certificado válido da nossa CA nunca chegue ao Zot? O Zot mantém a autorização por nome do certificado?

Versões:
- Caddy **v2.11.9** (último release de `caddyserver/caddy`). Tarball conferido com SHA-512 do `caddy_2.11.9_checksums.txt` e com o digest SHA-256 do asset no GitHub.
- Zot **v2.1.23** (último release de `project-zot/zot`). Binário `zot-linux-arm64`, sha256 `b66d90c4…` conferido com `checksums.sha256.txt`. O Zot não tem subcomando `version`; a versão vem do release.

Configuração do Caddy: a doc do Caddy (Context7, `/websites/caddyserver`) indica `client_auth { mode require_and_verify; trust_pool file <ca> }`. Usei essa forma. Placeholder do CN: `{http.request.tls.client.subject}`, que devolve `CN=ci-push`.

Autenticação no Zot: o Zot não consegue ler o certificado quando recebe HTTP simples, então a spike usa Basic auth (htpasswd, bcrypt) para `ci-push` e `vm-agent-01`. O Caddy coloca o Basic auth certo conforme o CN verificado. Isso é a própria pergunta do passo 4.

| Passo | Resultado | Evidência |
|---|---|---|
| 1. CA, certificado de servidor (`registry.scalia.test`), `client-ci` (CN `ci-push`), `client-agent` (CN `agent-vm-01`), certificado falso de outra CA com CN `ci-push` | **PASSOU** | `openssl verify` OK; certificado da CA falsa rejeitado pela CA do projeto |
| 2. Zot em HTTP em `127.0.0.1:5000`, filesystem, `accessControl` (ci-push: read, create; vm-agent-01: read), htpasswd | **PASSOU** (com Basic auth) | sem credencial: 401; `ci-push` com senha: 200 |
| 3a. Sem certificado de cliente | **PASSOU**: recusa no handshake | curl rc 56: `OpenSSL SSL_read: OpenSSL/3.5.5: error:0A00045C:SSL routines::tlsv13 alert certificate required, errno 0`. Podman rc 125: `remote error: tls: certificate required`. Zot recebeu 0 requisições |
| 3b. Certificado de outra CA (CN `ci-push`) | **PASSOU**: recusa no handshake | curl rc 56: `OpenSSL SSL_read: OpenSSL/3.5.5: error:0A000418:SSL routines::tlsv1 alert unknown ca, errno 0`. Podman (cliente Go) não envia esse certificado e recebe `remote error: tls: certificate required`, rc 125. Zot recebeu 0 requisições |
| 3c. Certificado do agente | **PASSOU**: GET 200; `podman pull` rc 0 | Zot registrou 3 requisições no pull |
| 3d. Certificado de CI | **PASSOU**: `podman push` rc 0 (manifesto gravado); `podman pull` rc 0 | 11 requisições no push |
| Extra. Certificado da CA do projeto com CN não mapeado (`stranger-vm-99`) | **PASSOU**: handshake OK, Caddy responde 403 | `no mapped identity for certificate`. Zot não é consultado |
| Extra. Agente tenta push | **PASSOU**: negado pelo Zot | `requested access to the resource is denied` (manifesto, HTTP 403 do Zot), rc 125 |
| 4. Identidade repassada pelo Caddy | **PARCIAL** (ver detalhes) | Caddy envia `X-Client-Cert-Subject: CN=ci-push` e troca o `Authorization` do cliente pelo Basic auth mapeado |
| 5. Limpeza | **PASSOU** | Caddy e Zot parados; `/root/spike-d4b` e a linha de `/etc/hosts` removidos; tags de teste removidas. Só `docker.io/library/alpine:3.20` permanece (já existia) |

### Detalhes que o plano precisa saber

1. **Confirmado: a recusa acontece no handshake, antes de qualquer HTTP.** Nos dois casos de recusa (sem certificado e certificado de outra CA), o Zot não recebeu nenhuma requisição. O Caddy não registra essas recusas no nível padrão de log (saída do processo sem linhas de handshake), então a recusa fica invisível sem configuração extra.
2. **Não confirmado: o Zot não autoriza por nome de certificado atrás do proxy.** O Zot recebe HTTP simples e conhece só o usuário do Basic auth (log do Zot: `"username":"ci-push"` e `"username":"vm-agent-01"`). A regra de CN da D4 deixa de ser usada pelo Zot. Quem traduz CN em usuário é o Caddy, pela configuração.
3. **Identidade repassada (passo 4).** Com um servidor eco atrás de uma segunda instância do Caddy, o upstream recebeu `X-Client-Cert-Subject: CN=ci-push` e `CN=agent-vm-01`. O `Authorization` enviado pelo cliente foi removido (`-Authorization`), e o upstream recebeu o Basic auth mapeado pelo Caddy (linhas de 97 e 101 caracteres, diferença de 4 = `ci-push` vs `vm-agent-01`).
4. **Negação de push do agente** continua valendo, mas porque o Caddy mapeia `vm-agent-01` para um usuário do Zot que só tem `read`. Se o mapeamento apontar para o usuário errado, a separação some sem aviso.
5. **Não verificado: o campo `trusted_ca_cert_file` (JSON).** O Context7 não retornou exemplo dele; a doc encontrada indica `trust_pool file`, que foi o que testei. Se o plano quiser o campo JSON, testar antes.
6. **Não verificado: o schema do Zot.** O schema tem as chaves `headers` e `proxy`, mas não investiguei o contexto delas e o binário foi removido na limpeza. Não há indício de que o Zot aceite identidade vinda de header; isso não foi testado.

### Decisão para ADR-026

**O proxy basta para a recusa no handshake, mas não para a autorização por nome de certificado dentro do Zot.** Caminho testado e recomendado para o plano: Caddy termina o mTLS e mapeia CN para usuário do Zot. O plano precisa acrescentar:

1. Tabela CN → usuário do Zot, versionada, com default-deny (CN não mapeado = 403, como no teste `stranger`).
2. Senhas dos usuários do Zot fora do repositório (secret store ou variável de ambiente), com rotação. Nesta spike elas ficam no ambiente do Caddy.
3. Duas listas de permissão (Zot `accessControl` e o mapeamento do Caddy). Mudança em uma exige teste na outra.
4. Log de recusas de handshake do Caddy (nível de log ou contador), senão as recusas não aparecem.
5. Testes de regressão para: certificado de CA falsa com CN `ci-push` e CN não mapeado.

Alternativa **não testada**: passagem TLS sem terminar (proxy L4), para o Zot fazer o handshake e a autorização por CN ficar nele, como na D4. Exigiria outro proxy ou módulo; não verifiquei nesta spike. Também não testei re-criptografar para o Zot com certificado do próprio proxy: o Zot veria só o certificado do proxy, sem identidade do cliente.

Não testado nesta spike: `trusted_ca_cert_file` em JSON; revogação (CRL/OCSP) e expiração; backend S3; passagem L4; `cosign` através do proxy.

Scripts e saídas brutas em `/private/tmp/claude-501/-Volumes-Gustavo-SSD-dev-scalia/71b8fe0f-878a-4508-a5fe-f4d74f404e4c/scratchpad/spike-d4b/`.
