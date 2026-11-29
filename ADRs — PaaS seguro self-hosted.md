# ADRs — PaaS seguro self-hosted

Nov 27, 2026 · @Beyond the Bytes

## Índice

Trinta e seis decisões: trinta e quatro vigentes (a 009 e a 018 com validações em spike) e duas substituídas. Cada ADR segue o formato Contexto → Decisão → Alternativas → Consequências → Revisar quando.

| ADR | Decisão                                                                                                                                         | Status                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| 001 | Orquestrador próprio em TypeScript, sem Kubernetes nem Nomad                                                                                    | Aceito                                          |
| 002 | Estado desejado + reconciliação, com estabilidade estática                                                                                      | Aceito                                          |
| 003 | Bun + Effect em todo o código próprio                                                                                                           | Aceito                                          |
| 004 | Podman + Quadlet como runtime de containers                                                                                                     | Aceito (complementado pelo 020)                 |
| 005 | Níveis de isolamento por serviço, gVisor como padrão                                                                                            | Substituído pelo 021                            |
| 006 | SO imutável das VMs com bootc                                                                                                                   | Substituído por ADR-037 |
| 007 | Agente declarativo, conexão de saída e separação de privilégios                                                                                 | Aceito                                          |
| 008 | Imagens assinadas obrigatórias, verificadas no agente                                                                                           | Aceito (custódia da chave alterada pelo 022)    |
| 009 | Transporte do agente: Effect RPC em vez de gRPC                                                                                                 | Aceito                                          |
| 010 | Caddy como proxy, com upstreams estáticos enviados pelo reconciler                                                                              | Aceito (TLS alterado pelo 025)                  |
| 011 | Cloudflare Tunnel como modo de exposição opcional                                                                                               | Aceito                                          |
| 012 | Malha WireGuard entre VMs                                                                                                                       | Aceito                                          |
| 013 | Segredos com envelope encryption (OpenBao) e entrega por arquivo                                                                                | Substituído pelo 019                            |
| 014 | Postgres gerenciado com PITR e restore testado semanalmente                                                                                     | Aceito (complementado pelo 029)                 |
| 015 | Compose traduzido para o modelo nativo, com política                                                                                            | Aceito                                          |
| 016 | Painel primeiro; arquivo de configuração opcional                                                                                               | Aceito                                          |
| 017 | Frontend: React 19.x, Tailwind, TanStack Router, Vite, Effect RPC, SPA                                                                          | Aceito                                          |
| 018 | Operações longas: reconcilers com fases na fase 1; DBOS para rotinas e workflows longos a partir da fase 2                                      | Aceito                                          |
| 019 | Segredos nativos com KEK selada no host do painel, sem OpenBao; secret manager externo opcional                                                 | Aceito                                          |
| 020 | Runtime endurecido: Podman rootful sem socket, `UserNS=auto`, SELinux MCS; nada de Docker no host                                               | Aceito                                          |
| 021 | Níveis de isolamento revisados: detecção de KVM, nunca rebaixar, Docker dentro de `microvm`                                                     | Aceito                                          |
| 022 | PKI própria dos agentes e chave de assinatura fora do painel                                                                                    | Aceito                                          |
| 023 | Rede entre VMs isolada por projeto: IPs roteáveis sobre WireGuard, bridge por projeto, nftables por identidade, DNS no agente                   | Aceito                                          |
| 024 | Topologia do plano de controle: 2 VMs de controle, painel ativo-ativo (refinado pelo ADR-038: um painel ativo por vez), Postgres com standby, KEK e CA no TPM                                    | Aceito (failover do Postgres alterado pelo 029) |
| 025 | Papéis das VMs e borda: DNS público para 2+ bordas, ACME centralizado no painel, sem on-demand TLS                                              | Aceito                                          |
| 026 | Registry próprio (Zot) com backend S3, acessível só pela malha                                                                                  | Aceito                                          |
| 027 | Integração com Cloudflare como provider de DNS gerenciado (registros como estado desejado)                                                      | Aceito                                          |
| 028 | Logs e métricas: journald → Vector na VM → VictoriaLogs e VictoriaMetrics por tenant, consultados só pelo painel                                | Substituído pelo 034 (Vector e coletor por VM) |
| 029 | Postgres gerenciado opcional: sem réplica roda sem Patroni; com réplica, cluster Patroni; PITR sempre; etcd em 2 VMs de controle + 1 testemunha | Aceito                                          |
| 030 | Conexões de storage S3 por organização: validação, credenciais mínimas, criptografia no cliente, múltiplos destinos                             | Aceito                                          |
| 031 | Gestão de VMs por pools no painel: pools da plataforma e da organização, restrição em cascata, política verificada no agente                    | Aceito                                          |
| 032 | Banco do painel: Drizzle ORM 1.0.0-rc.6 (fixado) sobre `@effect/sql-pg` 4.1.7; migrações com arquivo de descida manual | Aceito |
| 033 | Recursos da borda: bloqueio e permissão de IP por escopo, limites de requisição, cabeçalhos, redirecionamentos, autenticação antes do serviço | Aceito |
| 034 | Logs ao vivo sem coletor por VM: agente lê o stdout dos containers sob demanda; plataforma usa evlog em OTLP; sem histórico de logs de aplicações | Aceito |
| 035 | Registries externos: conexões por organização; padrão é importar (scan, SBOM, assinatura, Zot); confiança direta só com assinatura verificável e na Fase 2 | Aceito |
| 036 | Autenticação com Better Auth: sessões, login de CLI por dispositivo, 2FA, organizações com papéis, chaves de API com expiração; substitui as tabelas próprias de usuário, membro e token | Aceito |
| 037 | Hosts agnósticos ao sistema operacional: só o agente é instalado (`install.sh`); o SO é do operador e só é exibido; substitui o ADR-006 | Aceito |
| 038 | Um painel ativo por vez: lock consultivo do Postgres; o outro espera; os proxies levam ao ativo por um site interno mTLS | Aceito |

Um ADR aceito só muda por outro ADR que o substitua, com referência ao número antigo.

## Fundação

### ADR-001 — Orquestrador próprio em TypeScript

**Status:** Aceito

**Contexto:** precisamos gerenciar VMs, escolher runtime por projeto, verificar postura e aplicar patches do SO. Kubernetes cobre orquestração, mas não VMs, postura nem patches, e exige um time para operar. Nomad é maduro, mas usa licença BSL, que restringe produtos concorrentes da HashiCorp.

**Decisão:** escrever o orquestrador (scheduler, reconcilers, rollout) em TypeScript, usando peças maduras por baixo: Podman, systemd, Caddy, WireGuard.

**Alternativas:** Kubernetes (k3s) escondido atrás do painel; Nomad com driver Podman; fork do Uncloud.

**Consequências:**

- ✅ Escopo sob medida: VMs, postura e patches são cidadãos de primeira classe.
- ✅ Sem restrição de licença se a plataforma for vendida.
- ❌ Scheduler, failover e escala são responsabilidade nossa; exige simulação de cluster e testes de caos.

**Revisar quando:** precisarmos de mais de 50 VMs por painel, operators de terceiros ou multi-região.

### ADR-002 — Estado desejado + reconciliação, com estabilidade estática

**Status:** Aceito

**Contexto:** operações imperativas (scripts, SSH) deixam o sistema em estados intermediários quando falham no meio, e o painel vira ponto único de falha.

**Decisão:** toda mudança grava o estado desejado; reconcilers idempotentes convergem o estado real. Cada VM guarda o último estado desejado e converge sozinha. O painel nunca fica no caminho das requisições.

**Alternativas:** comandos imperativos com retry; painel como proxy síncrono das operações.

**Consequências:**

- ✅ Queda do painel não derruba apps; só para mudanças.
- ✅ Recuperação automática de falhas parciais.
- ❌ Consistência eventual: a UI mostra "convergindo" em vez de resposta imediata.

**Revisar quando:** nunca, salvo mudança de paradigma da plataforma.

### ADR-003 — Bun + Effect em todo o código próprio

**Status:** Aceito

**Contexto:** o time domina TypeScript. Um orquestrador precisa de erros explícitos, limpeza garantida de recursos, retries e testes sem infraestrutura real.

**Decisão:** Bun como runtime e Effect para efeitos, injeção de dependência (Layers), Schema, Schedule e RPC, no painel, no agente, no builder e na CLI.

**Alternativas:** Go (ecossistema de infraestrutura mais maduro); Node com bibliotecas avulsas.

**Consequências:**

- ✅ Uma linguagem e um contrato (Schema) de ponta a ponta.
- ✅ Layers em memória permitem testar cores e simular clusters.
- ❌ Curva de aprendizado do Effect; partes do Effect v4 ainda instáveis.
- ❌ Bun menos testado que Node em processos de longa duração: monitorar memória do agente.

**Revisar quando:** o agente apresentar problemas de memória ou estabilidade em Bun que não se resolvam.

## Runtime e isolamento

### ADR-004 — Podman + Quadlet como runtime

**Status:** Aceito · Complementado pelo ADR-020

**Contexto:** precisamos escolher o runtime OCI por container, supervisionar processos sem reinventar um supervisor e evitar um daemon com poder de root exposto.

**Decisão:** Podman, com cada réplica descrita como uma unidade Quadlet e supervisionada pelo systemd. O agente gera os arquivos e chama `systemctl`; a API do Podman só é acessível ao `agent-exec`.

**Alternativas:** Docker (daemon root, socket como vetor clássico de escalada); containerd direto (mais baixo nível, sem Quadlet).

**Consequências:**

- ✅ Runtime por container (`--runtime` runc, runsc ou kata).
- ✅ Containers sobrevivem a falhas do agente e do painel; systemd reinicia.
- ❌ Compatibilidade imperfeita com algumas extensões do Compose (mitigado pelo ADR-015).

**Revisar quando:** o Quadlet não suportar um recurso necessário de rede ou storage.

### ADR-005 — Níveis de isolamento, gVisor como padrão

**Status:** Substituído pelo ADR-021

**Contexto:** containers comuns compartilham o kernel do host, a maior superfície de ataque. Kata exige KVM, que muitas VMs de nuvem não oferecem.

**Decisão:** quatro níveis por serviço: `trusted` (runc, só infraestrutura da plataforma), `sandbox` (gVisor, padrão), `microvm` (Kata, quando a VM tem KVM) e `dedicated` (VM própria). A organização define quais níveis cada projeto pode usar.

**Alternativas:** runc para todos com hardening; Kata para todos.

**Consequências:**

- ✅ Isolamento de kernel por padrão, em qualquer VM.
- ✅ Isolamento por hardware disponível para código de terceiros.
- ❌ Overhead do gVisor em apps de I/O intenso; exige benchmark por tipo de app.
- ❌ O scheduler precisa considerar capacidades da VM (KVM) e o overhead do Kata.

**Revisar quando:** o overhead do gVisor passar de 10% nos apps típicos medidos.

### ADR-006 — SO imutável com bootc

**Status:** Substituído pelo ADR-037 (2026-11-29).

**Status:** Aceito

**Contexto:** patches manuais ou `unattended-upgrades` deixam VMs divergentes e sem rollback. Alterar a VM fora do pipeline deve ser detectável.

**Decisão:** o SO de toda VM é uma imagem bootc construída no CI (base CentOS Stream ou AlmaLinux), com agente, Podman, runtimes, Caddy e ferramentas de scan embutidos. Atualização atômica em ondas, com rollback automático.

**Alternativas:** Ubuntu ou Debian com updates automáticos; Flatcar ou Fedora CoreOS; Talos (só Kubernetes).

**Consequências:**

- ✅ Rollback atômico e detecção de desvio pelo digest da imagem.
- ✅ Scan e perfil CIS aplicados antes da imagem chegar às VMs.
- ❌ Só bases da família Red Hat; o pipeline da imagem vira peça crítica.
- ❌ VMs existentes sem bootc têm suporte reduzido (sem rollback atômico).

**Revisar quando:** surgir base bootc Debian ou Ubuntu madura, ou o pipeline da imagem causar incidentes.

## Agente e protocolo

### ADR-007 — Agente declarativo, com conexão de saída e separação de privilégios

**Status:** Aceito

**Contexto:** Coolify e Dokploy acessam os hosts por SSH root ou pelo socket do Docker; ambos tiveram falhas críticas em 2026 em que usuários de baixo privilégio executavam comandos como root. Agentes do tipo proxy, como o do Arcane, dão ao painel o poder total do socket.

**Decisão:**

- O agente abre a conexão para o painel (mTLS sobre WireGuard); nenhuma porta de gerenciamento fica aberta na VM.
- O painel envia estado desejado e operações de uma lista fechada e tipada, nunca comandos.
- Dois processos: `agent-net` (sem privilégios, rede e validação) e `agent-exec` (root mínimo, só executa a lista fechada por socket local).
- Identidade por VM com chave gerada localmente (vTPM quando houver) e certificado de 24 h.
- Duplo controle, verificado no agente, para exec e ações sensíveis.

**Alternativas:** SSH root (Coolify); socket do Docker (Dokploy, Openship); agente proxy (Arcane, Portainer).

**Consequências:**

- ✅ Painel comprometido não executa código arbitrário nos hosts.
- ✅ Falha no código de rede do agente não vira root.
- ❌ Toda nova capacidade exige uma operação nova na lista, com Schema e teste.
- ❌ Debug sem shell é mais trabalhoso; exige boa telemetria.

**Revisar quando:** uma operação recorrente não couber no modelo declarativo.

### ADR-008 — Imagens assinadas obrigatórias

**Status:** Aceito · Custódia da chave alterada pelo ADR-022 (sem OpenBao; chave no CI ou builder)

**Contexto:** sem verificação na ponta, quem controla o painel ou o registry controla o que roda nas VMs.

**Decisão:** o builder isolado assina toda release com cosign, gera SBOM (Syft) e roda Trivy. O agente só cria réplicas de imagens por digest com assinatura válida da chave do builder. A chave não fica no painel.

**Alternativas:** confiar no registry privado; assinatura opcional.

**Consequências:**

- ✅ Painel ou registry comprometidos não conseguem rodar imagens arbitrárias.
- ❌ Imagens de terceiros (ex.: bancos) precisam ser reconstruídas ou reassinadas pelo nosso CI.
- ❌ A chave do builder vira segredo crítico: guardada no OpenBao, com rotação.

**Revisar quando:** houver padrão de atestação de build (SLSA) mais adequado.

### ADR-009 — Transporte do agente: Effect RPC

**Status:** Aceito, confirmado no spike D3 com emenda: numeração de eventos, reconhecimento e retomada são código nosso; o Effect só reconecta e aplica backpressure por chunk (ver specs/001-foundation-mvp/spike.md)

**Contexto:** a arquitetura previa gRPC bidirecional com fallback para WebSocket e polling. O frontend já usa Effect RPC, que suporta HTTP, WebSocket e sockets com o mesmo contrato em Schema.

**Decisão proposta:** usar Effect RPC também entre agente e painel, sobre WebSocket (principal) e HTTP long polling (fallback), mantendo idempotência, numeração de eventos e retomada.

**Alternativas:** gRPC com Protobuf; WebSocket com protocolo próprio.

**Consequências:**

- ✅ Um contrato e um conjunto de Schemas para painel, front, CLI e agente.
- ❌ Perde-se o ecossistema gRPC (ferramentas, multiplexação HTTP/2 nativa).
- ❌ Depende da estabilidade do Effect RPC no Effect v4.

**Validar no protótipo:** reconexão com retomada, controle de fluxo entre comandos e logs, compatibilidade de versão entre painel e agente.

## Rede

### ADR-010 — Caddy com upstreams estáticos enviados pelo reconciler

**Status:** Aceito · Emissão de certificados alterada pelo ADR-025 (sem on-demand TLS nem storage compartilhado)

**Contexto:** o proxy precisa de TLS automático, domínios de clientes, troca de config sem downtime, health checks e pesos para canary. Upstreams dinâmicos do Caddy desativam os health checks ativos.

**Decisão:** Caddy em todas as VMs de borda, configurado pela Admin API (socket Unix, só o agente acessa) com a config completa gerada pelo core de Rede: upstreams estáticos, health checks ativos e passivos, storage de certificados compartilhado, on-demand TLS com endpoint `ask`, módulo de rate limit (build xcaddy).

**Alternativas:** Traefik com HTTP provider (atraso de polling); HAProxy (TLS automático menos prático); OpenResty; Envoy (complexo demais para o início).

**Consequências:**

- ✅ Troca atômica e sem downtime em deploys, escala e canary.
- ✅ Escrito em Go, sem a classe de falhas de memória de proxies em C.
- ❌ A config completa é reenviada a cada mudança; precisa caber no tempo de reconciliação com muitos domínios.

**Revisar quando:** uma borda passar de alguns milhares de hosts e a recarga completa ficar lenta.

### ADR-011 — Cloudflare Tunnel como modo de exposição opcional

**Status:** Aceito

**Contexto:** expor 80/443 nas bordas exige IP público e defesa própria contra DDoS. Alguns ambientes (staging, previews, o painel) não deveriam ser públicos.

**Decisão:** cada ambiente escolhe `direct`, `tunnel` ou `tunnel` com Cloudflare Access. No modo `tunnel`, `cloudflared` roda em cada borda (2+ réplicas), entrega ao Caddy local por loopback, e o túnel é gerenciado remotamente pela API. O Caddy continua sendo o roteador.

**Alternativas:** só modo direto; túnel substituindo o Caddy no roteamento.

**Consequências:**

- ✅ Nenhuma porta de entrada aberta; WAF e DDoS na borda da Cloudflare.
- ✅ Access dá SSO para previews e painel sem VPN.
- ❌ Dependência da Cloudflare: queda dela derruba apps em `tunnel`.
- ❌ Domínios fora da Cloudflare exigem Cloudflare for SaaS ou o modo `direct`.

**Revisar quando:** um cliente exigir outro provedor de borda.

### ADR-012 — Malha WireGuard entre VMs

**Status:** Aceito

**Contexto:** bordas precisam alcançar réplicas em qualquer VM, e agentes precisam de um canal privado para o painel, sem expor portas de app.

**Decisão:** malha WireGuard entre todas as VMs e o painel. Réplicas publicam portas só no IP WireGuard da VM; nftables limita a origem às bordas.

**Alternativas:** rede privada do provedor (não funciona entre provedores); Tailscale/Headscale; overlay VXLAN.

**Consequências:**

- ✅ Funciona entre provedores e atrás de NAT; criptografia em trânsito.
- ❌ Gestão de chaves e endereços é responsabilidade do core de Rede.
- ❌ MTU menor; precisa de ajuste para evitar fragmentação.

**Revisar quando:** o número de VMs tornar a malha completa custosa (centenas de nós).

## Dados e segredos

### ADR-013 — Segredos com envelope encryption e entrega por arquivo

**Status:** Substituído pelo ADR-019

**Contexto:** segredos em variáveis de ambiente vazam em `/proc`, logs e dumps. Um vazamento do banco do painel não pode expor segredos, e as VMs precisam religar os apps sem o painel.

**Decisão:**

- Valores cifrados (AES-256-GCM) no Postgres com uma chave por projeto (DEK), embrulhada por uma chave mestra (KEK) no Transit do OpenBao, que nunca sai de lá.
- Escopo organização → projeto → ambiente → serviço; previews nunca herdam produção.
- Entrega cifrada para a chave do agente da VM, montada como arquivo em `/run/secrets` pelo Quadlet; env só por compatibilidade.
- Cópia local selada pelo vTPM (quando existe) para a VM reiniciar sem o painel.
- Versões imutáveis ligadas à release; redação em logs; ver valor exige permissão e 2FA recente.

**Alternativas:** Vault da HashiCorp (BSL); SOPS/age no repositório; segredos só no Postgres com chave em arquivo.

**Consequências:**

- ✅ Banco do painel vazado não expõe segredos; cada VM só recebe o que roda.
- ❌ OpenBao vira dependência crítica: precisa de auto-unseal, backup próprio e alta disponibilidade.
- ❌ Cópia local na VM troca exposição por disponibilidade, de forma consciente.

**Revisar quando:** adotarmos credenciais dinâmicas (fase 4) ou um KMS gerenciado.

### ADR-014 — Postgres gerenciado com PITR e restore testado

**Status:** Aceito · Complementado pelo ADR-029

**Contexto:** backup que nunca foi restaurado não é garantia. Bancos compartilhados entre clientes violam o isolamento.

**Decisão:**

- Uma instância Postgres por projeto e ambiente, na rede do projeto, com imagem reconstruída e assinada no nosso CI.
- pgBackRest com full semanal, diferencial diário e WAL contínuo (PITR, RPO ≤ 5 min) para S3 externo com Object Lock e criptografia.
- Teste semanal automático de restore em ambiente isolado, com alerta em falha.
- Restore sempre para instância nova, com troca após validação.
- Runtime `trusted` endurecido por padrão, para evitar o overhead de I/O do gVisor.

**Alternativas:** Postgres compartilhado com um banco por cliente; serviço gerenciado externo (Neon, RDS); dumps lógicos periódicos.

**Consequências:**

- ✅ Isolamento de dados por cliente e PITR em todos os ambientes.
- ❌ Mais instâncias, mais recursos; instâncias ociosas consomem memória.
- ❌ Banco em `trusted` divide o kernel do host; mitigado pela imagem controlada e por `microvm` ou `dedicated` quando a organização exigir.

**Revisar quando:** a densidade de instâncias ociosas pesar no custo; considerar escala a zero do compute.

## Deploy e DX

### ADR-015 — Compose traduzido, com política

**Status:** Aceito

**Contexto:** muitos projetos já têm `docker-compose.yml`. Rodar o Compose como está permite `privileged`, bind mounts do host e montar o socket do runtime, o que anula o isolamento.

**Decisão:** cada serviço do Compose é convertido para o modelo nativo (serviço, réplicas, limites, volumes gerenciados, domínios). Campos perigosos são recusados com erro que explica o motivo; imagens de banco geram sugestão de banco gerenciado.

**Alternativas:** rodar o Compose como está (Openship); não suportar Compose.

**Consequências:**

- ✅ O usuário traz o que já tem e ganha isolamento, limites e backup.
- ❌ Alguns Compose válidos não sobem sem ajuste; exige boa documentação de migração.

**Revisar quando:** um campo recusado for pedido com frequência e houver forma segura de suportá-lo.

### ADR-016 — Painel primeiro; arquivo de configuração opcional

**Status:** Aceito

**Contexto:** exigir arquivo de configuração atrasa o primeiro deploy; não ter arquivo impede revisão em PR e reprodutibilidade.

**Decisão:** detecção automática e painel como caminho padrão. `platform.config.ts` ou `.json` são opcionais; o arquivo TypeScript só executa dentro do builder isolado e gera JSON validado pelo mesmo Schema. Campos definidos no arquivo ficam bloqueados no painel. Segredos nunca vão no arquivo.

**Alternativas:** arquivo obrigatório (estilo Fly.io); só painel.

**Consequências:**

- ✅ Zero config para começar; infraestrutura como código para quem quiser.
- ❌ Duas fontes de configuração exigem regra clara de precedência e indicação visual no painel.

**Revisar quando:** a maioria dos projetos usar o arquivo; considerar torná-lo o padrão.

### ADR-017 — Frontend: React 19.x, Tailwind, TanStack Router, Vite, Effect RPC

**Status:** Aceito

**Contexto:** o painel é todo autenticado, com muita atualização ao vivo (logs, métricas, deploys). Solid 2.0 é mais rápido e enxuto, mas ficou estável em novembro de 2026.

**Decisão:** SPA estática com React 19.x e React Compiler, Tailwind, TanStack Router e Vite. Comunicação por Effect RPC, com `RpcGroup` e Schemas compartilhados com painel e CLI, e streams sobre WebSocket para dados ao vivo.

**Alternativas:** Solid 2.0; Next.js ou outro meta-framework com SSR; tRPC ou REST com OpenAPI.

**Consequências:**

- ✅ Ecossistema maduro e contratação ampla.
- ✅ SPA sem servidor de renderização: menor superfície de ataque e CSP estrita.
- ✅ Contrato único e erros tipados de ponta a ponta.
- ❌ Listas ao vivo exigem virtualização e cuidado com re-render.
- ❌ Cache de estado de servidor no front ainda a definir (TanStack Query ou estado reativo do Effect).

**Revisar quando:** a performance das telas ao vivo não atingir o RNF-22, ou o ecossistema do Solid 2.0 amadurecer.

### ADR-018 — Execução durável para operações longas

**Status:** Aceito (revisado em 27/11/2026; a proposta anterior era Effect Workflow)

**Contexto:** deploy, patch, drain e restore duram de minutos a horas e não podem deixar containers órfãos ou estados pela metade se o painel reiniciar. A plataforma também precisa de rotinas internas agendadas (verificar nova imagem do SO, scans de postura, rotação de certificados, teste de restore, expiração de previews, limpeza). O ADR-002 já define estado desejado + reconciliação.

**Decisão:**

- **Fase 1:** rollout, rollback, drain e escala são registros de estado desejado com fase (`pending → scaling_new → health_wait → shifting_traffic → done`, ou `rolling_back`), avançados um passo idempotente por ciclo pelos reconcilers. Timers viram colunas `deadline`. Sem motor de workflow.
- **Fase 2:** DBOS (biblioteca sobre o Postgres do painel, schema `dbos`) para rotinas agendadas da plataforma e workflows longos com passos heterogêneos, começando pela onda de patch do SO: verificar imagem nova → validar assinatura e scan → canário → esperas duráveis → ondas → compensação (`desired_os_digest` anterior) → relatório.
- **Fase 3:** pipeline de build, ciclo de vida de previews e teste semanal de restore reaproveitam o DBOS.
- O DBOS roda só dentro do api. Nunca fala com o agente: só grava estado desejado e chama serviços externos (builder por RPC, S3, DNS, ACME). O builder não acessa o banco.
- Limite de concorrência (builds, uma onda de patch por vez) com as filas do DBOS ou `SELECT … FOR UPDATE SKIP LOCKED`.
- Crons dos apps dos usuários (RF-19) **não** usam o DBOS: rodam na VM como systemd timer gerado pelo Quadlet, atribuídos a uma VM pelo scheduler, para continuarem com o painel fora (ADR-002, RNF-14).
- Acesso ao DBOS atrás de uma interface própria (`DurableExecutor`), para permitir troca.

**Alternativas:** Effect Workflow + Cluster (alpha, API instável); Temporal (maduro, mas mais um cluster crítico para operar e proteger, e o SDK TypeScript provavelmente exige Node); Restate (licença BSL); fila no Postgres escrita por nós (plano B); BullMQ com Redis (durabilidade fraca).

**Consequências:**

- ✅ Nenhum serviço novo: o checkpoint do workflow e o estado desejado podem ir na mesma transação, com um único backup.
- ✅ Um só modelo mental na fase 1 (reconciliação) e retomada natural após reinício (RNF-31, RNF-32).
- ❌ DBOS é mais novo que o Temporal; suporte a Bun não confirmado.
- ❌ Rotinas da plataforma param com o painel fora (aceitável: não afetam o tráfego).

**Validar no spike (antes da fase 2):** DBOS rodando em Bun; agendamento executado exatamente uma vez com várias instâncias do painel; matar o painel no meio de uma onda de patch sem deixar VM pela metade. Se falhar, plano B: fila no Postgres com `SKIP LOCKED` e tabela de rotinas com `next_run_at`.

**Revisar quando:** a máquina de estado dos rollouts ficar difícil de manter, ou o DBOS falhar no spike.

## Revisões

### ADR-019 — Segredos nativos sem OpenBao, com secret manager externo opcional

**Status:** Aceito · Substitui o ADR-013

**Contexto:** o ADR-013 colocava a chave mestra (KEK) no Transit do OpenBao, o que adiciona um serviço crítico que exige auto-unseal, backup e alta disponibilidade. Os usuários devem poder guardar segredos no próprio Scalia, e alguns já usam um secret manager.

**Decisão:**

- Envelope encryption mantido: valores com AES-256-GCM e uma DEK por projeto, embrulhada pela KEK.
- KEK fora do banco, selada pelo TPM do host do painel (`systemd-creds`). Sem TPM: arquivo `0400` em disco cifrado com LUKS, com risco documentado.
- KEK versionada. A rotação re-embrulha as DEKs sem recifrar os valores.
- Backup da KEK cifrado, offline e dividido entre administradores (Shamir), com recuperação testada.
- Escopo, entrega ao agente, `/run/secrets`, cópia selada na VM, versões imutáveis por release, redação em logs e 2FA para revelar continuam como no ADR-013.
- Secret manager externo opcional: o segredo vira referência (`ext://aws-sm/...`, `ext://vault/...`). O painel resolve o valor no deploy, mantém em memória, cifra para o agente e fixa a versão na release. Refresh opcional gera uma versão nova.
- Autenticação no manager externo por federação OIDC (o Scalia como emissor) quando possível; senão, a credencial vira segredo nativo do projeto.
- Providers via interface `SecretProvider` (Effect Layer): AWS Secrets Manager, GCP Secret Manager, Azure Key Vault, Vault/OpenBao do cliente, Infisical, Doppler.
- Opção para organizações exigentes: KEK em KMS externo do cliente, pela mesma interface.
- Decifrar só sob demanda (deploy, revelação), sempre auditado, com alerta para volume fora do padrão.

**Alternativas:** manter o OpenBao (ADR-013); KMS da nuvem como padrão (amarra a um provedor); KEK em variável de ambiente (exposta em `/proc`).

**Consequências:**

- ✅ Nenhuma dependência nova; um vazamento do banco ou do backup não expõe segredos.
- ✅ Usuários com manager próprio continuam com ele.
- ❌ Invasão do host do painel expõe a KEK e todos os segredos nativos. Mitigação: host dedicado, bootc mínimo, sem SSH, KEK selada no TPM.
- ❌ O painel vê em memória os valores de managers externos ao resolvê-los.
- ❌ Perder a KEK sem backup significa perder todos os segredos.

**Revisar quando:** um cliente exigir que valores externos nunca passem pelo painel (o agente buscaria direto), ou uma auditoria exigir HSM.

### ADR-020 — Runtime endurecido, sem Docker no host

**Status:** Aceito · Complementa o ADR-004

**Contexto:** o ADR-004 escolheu Podman + Quadlet, mas não definiu rootful ou rootless nem o hardening por container. O `runsc --rootless` não suporta `create` nem Netstack; o Kata não suporta rootless. A rede por projeto exige controle de nftables. O vetor explorado no Coolify e no Dokploy é o socket de um daemon root.

**Decisão:**

- Podman rootful, operado só pelo `agent-exec` por unidades Quadlet do sistema e `systemctl`. Sem `podman.socket` ativo nem API exposta.
- Toda réplica com `UserNS=auto` (root do container não é root do host), SELinux `container_t` com rótulo MCS único, seccomp, `NoNewPrivileges`, capabilities zeradas por padrão, rootfs somente leitura e `/tmp` em tmpfs.
- Nenhum Docker Engine (`dockerd`) no host, nem com Kata: o risco está no socket, que permite `--privileged` e montar o host, contornando o isolamento.
- Usuários não são restringidos: Dockerfile, imagens OCI e Compose (ADR-015) funcionam; Docker dentro do app é permitido no nível `microvm` (ADR-021).
- Build de imagens com Buildah rootless dentro do builder isolado (fase 3).

**Alternativas:** Podman rootless por projeto (sem Kata, rede em userspace, gVisor limitado); Docker Engine com Kata; containerd + nerdctl.

**Consequências:**

- ✅ Quatro camadas independentes (user namespace, gVisor, SELinux, seccomp/capabilities), sem daemon nem socket.
- ✅ O dev não percebe diferença.
- ❌ Imagens que exigem root real (por exemplo, bind na porta 80) precisam de ajuste; o erro explica a correção.
- ❌ A combinação Quadlet + `runsc` + `UserNS=auto` + SELinux não tem fonte que a confirme: é o primeiro teste do spike da fase 1.

**Achado do spike (27/11/2026, OrbStack, Podman 5.7, runsc release-20261123.1):** sob runsc, `UserNS=auto` é ignorado e o mapa de UID fica identidade. A raiz do container é a raiz do host. Mitigação adotada: a unidade roda com UID não-root (padrão 10000) e capacidades zeradas. Detalhes em `specs/001-foundation-mvp/spike.md`.

**Revisar quando:** o spike falhar, ou o rootless ganhar suporte completo a gVisor e microVM.

### ADR-021 — Níveis de isolamento revisados

**Status:** Aceito · Substitui o ADR-005

**Contexto:** o ADR-005 definiu `trusted`, `sandbox`, `microvm` e `dedicated`. A documentação do Kata (3.2) diz que ele não suporta Podman, e o Kata só roda com KVM, que muitas VMs de nuvem não têm ou oferecem apenas aninhado e lento. Alguns apps precisam de Docker dentro (CI, Testcontainers).

**Decisão:**

- Níveis mantidos: `trusted` (runc, só infraestrutura da plataforma e bancos gerenciados do ADR-014), `sandbox` (gVisor, padrão), `microvm` e `dedicated` (VM própria). A organização define quais níveis cada projeto pode usar.
- `microvm` implementado com Kata **ou** libkrun, decidido em spike na fase 4. Plano B: containerd no host só para `microvm`, operado pelo `agent-exec`, sem socket exposto.
- Detecção de capacidade pelo agente, no registro e a cada boot e onda de patch: flags `vmx`/`svm`, módulo KVM, `/dev/kvm` acessível, checagem do runtime (`kata-runtime check` ou equivalente) e teste real subindo uma microVM mínima, com tempo de boot medido. Só declara `microvm: true` se tudo passar e o boot ficar abaixo de um limite configurável.
- O scheduler só posiciona `microvm` em VMs capazes. Uma VM que perde a capacidade é drenada desses serviços.
- O painel valida ao salvar: nível permitido para a organização e VMs capazes suficientes para as réplicas e o `min_available`. Senão, erro explicativo.
- Nunca rebaixar em silêncio: sem VM capaz, o deploy falha. Não cai para gVisor.
- Recurso `docker` por serviço, só em `microvm` ou `dedicated`: `dockerd` roda dentro da microVM ou da VM própria. Em `sandbox`, pedir `docker` gera erro indicando o nível necessário.

**Alternativas:** Kata para todos (exige KVM); rebaixar automaticamente para gVisor (quebra a expectativa de isolamento); proibir Docker dentro dos apps.

**Consequências:**

- ✅ Isolamento de kernel por padrão em qualquer VM; isolamento por hardware só onde ele funciona de verdade.
- ✅ Docker disponível para quem precisa, sem daemon no host.
- ❌ O scheduler considera capacidades e o overhead da microVM.
- ❌ O runtime de `microvm` ainda está indefinido até o spike.

**Revisar quando:** o overhead do gVisor passar de 10% nos apps típicos, ou o spike definir o runtime de `microvm`.

### ADR-022 — PKI própria dos agentes e chave de assinatura fora do painel

**Status:** Aceito · Altera a custódia de chaves dos ADR-007 e ADR-008

**Contexto:** sem OpenBao (ADR-019), a emissão dos certificados de 24 h dos agentes e a guarda da chave de assinatura das imagens ficam sem dono. Se a chave de assinatura estiver no painel, um painel invadido assina imagens maliciosas e o ADR-008 perde o sentido. O builder só chega na fase 3, mas o RNF-04 vale desde a fase 1.

**Decisão:**

- CA raiz offline. CA intermediária no painel, com a chave selada como a KEK (ADR-019). Certificados emitidos com biblioteca madura (`@peculiar/x509` + WebCrypto), sem criptografia escrita por nós.
- Com o painel fora por mais de 24 h, os apps seguem rodando; o agente só reconecta quando houver certificado novo.
- Chave de assinatura das imagens nunca no painel: fica no CI na fase 1 e no builder isolado a partir da fase 3, selada no host do builder ou em KMS externo opcional (o cosign suporta AWS, GCP, Azure e Vault). Rotação documentada.
- Uso das chaves (emissão, revogação, assinatura) registrado na auditoria.

**Alternativas:** OpenBao PKI e Transit; step-ca (mais um serviço); assinatura no painel (rejeitada).

**Consequências:**

- ✅ Nenhum serviço novo; um painel invadido não consegue assinar imagens.
- ❌ A chave do CI ou builder vira o segredo mais crítico do sistema.
- ❌ A CA intermediária no host do painel tem a mesma exposição da KEK.

**Revisar quando:** houver padrão de atestação (SLSA) adequado ou HSM disponível.

### ADR-023 — Rede entre VMs isolada por projeto

**Status:** Aceito · Detalha os ADR-012 e RF-21/RF-35

**Contexto:** a rede do Podman é local à VM. O RF-21 exige rede isolada por projeto e ambiente e o RF-35 exige DNS entre serviços do mesmo ambiente, mas réplicas do mesmo ambiente ficam em VMs diferentes. O RF-21 bloqueia saída para faixas privadas, e a malha WireGuard usa faixas privadas. Uma VM comprometida não pode se passar por réplicas de outras VMs.

**Decisão:**

- **Endereçamento (IPAM no core de Rede):**
  - `10.200.0.0/16`: IPs WireGuard das VMs e do painel.
  - `10.96.0.0/12`: IPs das réplicas. Cada VM recebe um bloco `/22`. Dentro dele, cada par (projeto, ambiente) presente na VM recebe uma sub-rede `/27`.
  - IPs são atribuídos pelo agente a partir do estado desejado; o container não escolhe o próprio IP.
- **Roteamento:** IPs de réplica são roteáveis, sem NAT entre réplicas. No WireGuard, o `AllowedIPs` de cada VM contém só o IP dela e o bloco `/22` dela. Uma VM comprometida não consegue injetar pacotes com IP de réplica de outra VM.
- **Isolamento local:** uma bridge (rede Podman) por projeto e ambiente em cada VM. Réplicas de projetos diferentes nunca dividem domínio L2, o que elimina spoofing de ARP entre projetos.
- **Política (nftables, gerada pelo reconciler, aplicada pelo `agent-exec`):**
  - Conjuntos nomeados por (projeto, ambiente) com os IPs de todas as réplicas, em todas as VMs. Cada VM recebe só os conjuntos dos projetos que hospeda.
  - Permitido: réplica → réplica do mesmo conjunto; VMs de borda → portas declaradas das réplicas; réplica → DNS interno.
  - Bloqueado: entre conjuntos diferentes; para `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, `169.254.0.0/16` (inclui o metadata da nuvem) e para os IPs das VMs e do painel.
  - Antispoofing: cada interface de container só pode enviar pacotes com o IP atribuído a ela.
  - Política padrão: negar.
- **Saída para internet:** permitida por padrão com masquerade na VM. Allowlist de destinos por projeto fica para a fase 2.
- **DNS interno:** resolvedor embutido no `agent-net`, escutando no gateway de cada bridge. Responde `<serviço>.<ambiente>.internal` só com IPs do mesmo conjunto (a visão depende do IP de origem) e encaminha o resto ao resolvedor upstream. Registros A com várias réplicas e TTL curto.
- **Criptografia:** tráfego entre VMs cifrado pelo WireGuard; dentro da VM o tráfego não sai do kernel do host.
- **MTU:** WireGuard em 1420 e bridges e containers em 1380, para evitar fragmentação.
- **Bancos gerenciados:** a instância Postgres (ADR-014) fica na bridge do próprio projeto e ambiente, com as mesmas regras.

**Alternativas:**

- VXLAN por projeto sobre WireGuard: L2 separado entre VMs, mas com mais estado, mais MTU perdido e mais pontos de falha.
- Uma bridge por VM com isolamento só por nftables: mais simples, mas réplicas de projetos diferentes dividem L2.
- Cilium/eBPF: feito para Kubernetes, exige toda a pilha dele.
- Nebula ou Tailscale: isolamento por host, não por container.
- Proxy por VM (sidecar compartilhado) com IP virtual por serviço: evita o cache de DNS dos clientes, mas acrescenta mais uma peça no caminho dos dados.

**Consequências:**

- ✅ Isolamento por projeto entre VMs com peças do kernel (WireGuard, bridge, nftables), sem plano de dados novo.
- ✅ Identidade de rede amarrada ao WireGuard: VM comprometida só fala com os IPs dela.
- ✅ Funciona entre provedores e atrás de NAT.
- ❌ O core de Rede gerencia IPAM, conjuntos e regras; exige testes de política (matriz origem × destino) a cada mudança.
- ❌ Balanceamento por DNS depende de o cliente respeitar o TTL; clientes que cacheiam para sempre veem réplicas antigas. Teto conhecido: adotar IP virtual por serviço se isso aparecer.
- ❌ Limites fixos: 1.024 VMs no `/12`; 32 pares (projeto, ambiente) e 30 réplicas por par em cada VM.
- ❌ Rede com gVisor (Netstack) sobre bridge precisa entrar no spike da fase 1.

**Conexão entre projetos (exceção explícita):**

- Por padrão, nenhum projeto alcança outro. Um serviço só fica acessível a outro projeto com uma conexão explícita.
- O dono marca o serviço como compartilhável; o admin do projeto consumidor pede acesso a serviço e porta; o admin do projeto dono aprova.
- Escopo mínimo: um serviço, uma porta, uma direção. Não existe liberar o projeto inteiro.
- Só entre ambientes equivalentes (produção com produção). Previews nunca recebem conexão para produção.
- Sem transitividade. Só dentro da mesma organização na fase 1.
- Implementação: regra nftables do conjunto consumidor para os IPs do serviço e a porta; nome `<serviço>.<ambiente>.<projeto>.internal` resolvível só pelo consumidor.
- Auditada, revogável na hora (removida no próximo ciclo de reconciliação) e com prazo de validade opcional.

**Validar no spike da fase 1:** réplica do projeto A em uma VM não alcança réplica do projeto B em outra VM; réplica não alcança `169.254.169.254` nem IPs WireGuard; IP forjado é descartado; DNS do projeto A não resolve nomes do B; gVisor funciona na bridge com o MTU definido.

**Revisar quando:** um único (projeto, ambiente) precisar de mais de 30 réplicas numa VM, a malha passar de centenas de nós, ou o cache de DNS dos clientes virar problema recorrente.

### ADR-024 — Topologia do plano de controle

**Status:** Aceito · Failover do Postgres e VM testemunha alterados pelo ADR-029

**Contexto:** o painel não pode rodar dentro da própria plataforma (dependência circular). O RNF-11 pede 99,5% na fase 1 e o RNF-13 restore em até 30 min. Sem OpenBao, a KEK e a CA intermediária ficam seladas no TPM do host do painel (ADR-019, ADR-022).

**Decisão:**

- Duas VMs com papel `control`, fora do scheduling de apps, com imagem bootc própria e mínima: sem SSH, acesso administrativo só pela malha WireGuard ou Cloudflare Access.
- Painel sem estado, ativo-ativo nas duas VMs. O DBOS (ADR-018) coordena a execução entre as instâncias.
- Postgres do painel: primário em uma VM e standby com replicação em streaming na outra. Promoção por comando documentado (`scalia control failover`). Sem Patroni nem etcd na fase 1.
- pgBackRest com WAL contínuo para S3 externo com Object Lock. Restore testado mensalmente (RNF-13).
- KEK e CA intermediária seladas no TPM de cada VM de controle, provisionadas a partir dos fragmentos Shamir na instalação ou na troca de host.
- Acesso de usuários, CLI e MCP por HTTPS via borda (Caddy) ou Cloudflare Access. Os agentes conectam pela malha WireGuard.
- Monitor externo fora da plataforma (RNF-34).
- Instalação por `scalia init`: gera a CA raiz (guardada offline), a KEK e os fragmentos Shamir, sela tudo nos TPMs, cria o primeiro admin e registra as VMs de controle.

**Alternativas:** uma VM de controle só (restore como única recuperação); Patroni com etcd (failover automático, mais três peças); Postgres gerenciado externo (amarra a um provedor); painel dentro da plataforma (dependência circular).

**Consequências:**

- ✅ Queda de uma VM de controle não para o painel; queda das duas não afeta o tráfego (ADR-002).
- ✅ Poucas peças: duas VMs, um Postgres replicado, nenhum coordenador extra.
- ❌ Failover do banco é manual: o RTO depende de alguém acionar o comando (meta a definir).
- ❌ Provisionar uma VM de controle nova exige reunir os fragmentos Shamir.

**Revisar quando:** o RTO manual não atender o SLO, ou o painel precisar de mais de duas instâncias.

### ADR-025 — Papéis das VMs e borda

**Status:** Aceito · Altera a parte de TLS do ADR-010

**Contexto:** scheduler, Caddy e `cloudflared` dependem de saber o papel de cada VM. Com 2+ bordas, o ACME do Caddy precisa de storage compartilhado com lock, e o on-demand TLS abre espaço para abuso de emissão. O wildcard do subdomínio automático exige DNS-01, e a credencial do DNS não deveria ficar nas bordas, que são expostas à internet.

**Decisão:**

- **Papéis por VM** (labels no registro, combináveis em ambientes pequenos):
  - `control`: só plano de controle (ADR-024).
  - `edge`: Caddy e, no modo `tunnel`, `cloudflared`.
  - `worker`: réplicas de apps e bancos.
  - `builder`: build isolado (fase 3).
- Na fase 1, `edge` + `worker` podem dividir a VM. `control` e `builder` nunca dividem VM com outros papéis.
- Capacidades detectadas pelo agente (KVM, vTPM, disco, CPU) ficam separadas dos papéis (ADR-021).
- **DNS público:** o domínio da plataforma (ex.: `*.apps.<domínio>`) aponta para todas as bordas saudáveis, com health check do provedor de DNS (Cloudflare, Route 53 ou equivalente) ou com o balanceador do provedor de nuvem. Domínios de clientes usam CNAME para um alvo estável (`edge.<domínio>`); domínio raiz usa registros A ou ALIAS.
- **ACME centralizado no painel**, nunca nas bordas:
  - Wildcard do domínio da plataforma via DNS-01. A credencial do DNS fica só no painel, como segredo nativo (ADR-019).
  - Domínio de cliente: só depois da verificação de posse (TXT). Emissão via HTTP-01: o painel publica o token do desafio como resposta estática no Caddy de todas as bordas, pelo estado desejado.
  - Certificados e chaves entregues às bordas cifrados para a chave do agente (como segredos) e guardados localmente. A borda reinicia sem o painel.
  - Renovação como rotina (máquina de estado na fase 1, DBOS a partir da fase 2), com alerta a partir de 21 dias do vencimento.
- Sem on-demand TLS e sem storage de certificados compartilhado entre bordas.

**Alternativas:** on-demand TLS com endpoint `ask` (ADR-010 original); storage compartilhado do Caddy em Postgres ou S3; token de DNS nas bordas.

**Consequências:**

- ✅ Nenhuma credencial de DNS nem conta ACME exposta nas bordas.
- ✅ Sem abuso de emissão: só domínios verificados recebem certificado.
- ✅ Bordas sem estado compartilhado: adicionar ou remover borda não envolve lock.
- ❌ Painel fora por muito tempo impede emissão nova e renovação. A validade de 90 dias e a renovação aos 30 dias dão margem.
- ❌ Um domínio novo leva alguns ciclos de reconciliação até ter TLS.

**Revisar quando:** o número de domínios de clientes tornar a distribuição completa para todas as bordas lenta (ADR-010).

### ADR-026 — Registry próprio

**Status:** Aceito, com proxy de handshake confirmado no spike D4b (Caddy v2.11.9, Zot v2.1.23). Certificado sem CA confiável ou sem certificado é recusado no handshake, com zero requisições chegando ao Zot. Premissa corrigida: por trás do proxy, o Zot vê HTTP simples e não usa o CN; a identidade vira usuário de basic-auth mapeado pelo proxy, com negação por padrão, senhas do Zot como segredo e registro das recusas (ver specs/001-foundation-mvp/spike.md).

**Contexto:** o agente só roda imagens assinadas, por digest (ADR-008). VMs novas e réplicas remanejadas precisam baixar imagens. Imagens de terceiros (por exemplo, bancos) precisam ser reassinadas pelo nosso CI.

**Decisão:**

- Zot (OCI nativo, binário único, Apache 2.0, suporte a referrers do cosign) em duas instâncias nas VMs de controle, com backend S3 compartilhado.
- Acessível só pela malha WireGuard. Sem exposição pública.
- Pull só pelos agentes, autenticados pelo certificado de VM (mTLS). Push só pelo CI (fase 1) ou builder (fase 3), cada um com credencial própria.
- Imagens de terceiros entram por importação: pull por digest → scan (Trivy) → SBOM → assinatura pelo CI → push. Nunca puxadas direto da internet pelo agente.
- Limpeza: mantém as imagens das releases retidas e apaga o resto por rotina.
- As VMs mantêm as imagens em uso no cache local do Podman, então reinício de VM não depende do registry.

**Alternativas:** Harbor (completo, mas pesado: vários serviços e Redis); Distribution (mais simples, menos recursos de assinatura); registry do provedor de nuvem (amarra a um provedor).

**Consequências:**

- ✅ Um único lugar de imagens confiáveis, fora da internet pública.
- ✅ Registry fora do ar só impede deploy novo e remanejamento, não o tráfego.
- ❌ Mais um serviço nas VMs de controle, com backup no S3.

**Revisar quando:** for preciso replicar imagens entre regiões, ou adotar atestações SLSA.

### ADR-027 — Integração com Cloudflare para domínios

**Status:** Aceito · Complementa os ADR-011 e ADR-025

**Contexto:** configurar domínio manualmente (TXT, CNAME, espera de propagação) atrasa o primeiro deploy. Muitos usuários já têm as zonas no Cloudflare, e o ADR-011 já usa Cloudflare Tunnel e Access.

**Decisão:**

- Conexão por organização com API Token de escopo mínimo: só as zonas escolhidas, Zone:Read e DNS:Edit; Tunnel e Access só quando esses modos forem usados. Global API Key é recusada. Na conexão, o painel verifica as permissões e recusa token com permissão demais. O token é segredo nativo (ADR-019).
- O usuário escolhe uma zona conectada e o host. Controle da zona pelo token já prova a posse, sem verificação por TXT.
- Registros DNS são estado desejado: o reconciler cria, corrige desvios e remove. Só toca registros marcados no campo `comment` (`managed-by: scalia/<id>`). Conflito com registro existente gera erro explicativo e nunca sobrescreve.
- TLS conforme o modo:
  - `direct` sem proxy: ACME via DNS-01 pela API.
  - `direct` com proxy da Cloudflare: Full (strict) obrigatório, com certificado ACME ou Origin CA na borda.
  - `tunnel`: TLS na Cloudflare; rota e CNAME do túnel criados pela API.
- Domínio fora do Cloudflare continua no fluxo manual do ADR-025.
- Interface `DnsProvider` (Effect Layer): Cloudflare primeiro, Route 53 e outros sob demanda.
- Toda mudança de registro é auditada. Desconectar a conta não apaga registros sem confirmação.

**Alternativas:** só configuração manual; Global API Key (acesso total à conta); external-dns como peça separada.

**Consequências:**

- ✅ Domínio próprio com TLS em segundos, sem passo manual.
- ✅ Registros do usuário protegidos.
- ❌ O token do Cloudflare passa a ser segredo sensível: quem o tem altera o DNS das zonas conectadas.
- ❌ Dependência da API da Cloudflare para mudanças de domínio (o tráfego existente não é afetado).

**Revisar quando:** outro provider de DNS for pedido com frequência.

### ADR-028 — Pipeline de logs e métricas

**Status:** Substituído pelo ADR-034 (a parte de coleta de logs de aplicações por VM foi removida; logs ao vivo passam pelo agente)

**Contexto:** o RF-62 (logs e métricas ao vivo por serviço) é P0 na fase 1. O RNF-22 exige 1.000 linhas por segundo sem travar a UI, o RNF-30 exige OpenTelemetry nos componentes da plataforma, e o RF-40 exige redação de segredos. Logs de projetos diferentes não podem se misturar, e logs não podem se perder com o painel fora.

**Decisão:**

- **Coleta:** containers logam no journald (log driver do Podman via Quadlet). O Vector, embutido na imagem bootc e configurado pelo agente, lê o journald, marca cada linha com organização, projeto, ambiente, serviço, réplica e release, aplica redação e envia. Buffer em disco: com o destino fora, nada se perde até o limite configurado.
- **Redação:** padrões genéricos (tokens, chaves, JWT) e os valores exatos dos segredos entregues àquela VM, que o agente passa ao Vector por arquivo em tmpfs legível só pelo usuário do Vector.
- **Armazenamento:** VictoriaLogs e VictoriaMetrics (binário único cada, Apache 2.0, aceitam OTLP). Tenant = projeto + ambiente, com separação nativa de tenants. Na fase 1 rodam nas VMs de controle com limites de cgroup; a partir da fase 2 ganham o papel próprio `observability`.
- **Métricas:** cgroups de cada réplica (CPU, memória, I/O, rede, reinícios), Caddy por host (requisições, latência, status) e métricas da VM. Componentes da plataforma enviam métricas, logs e traces por OTLP (RNF-30); armazenamento de traces na fase 2.
- **Acesso:** os stores só são alcançáveis pela malha WireGuard. O Vector autentica com o certificado da VM (mTLS). Usuários nunca falam com os stores: o painel consulta com o tenant derivado do RBAC e transmite ao vivo por Effect RPC sobre WebSocket, com backpressure e amostragem no servidor quando passar do limite da UI.
- **Retenção:** padrão de 7 dias para logs e 30 dias para métricas, configurável por organização. A auditoria não passa por aqui: fica no Postgres e no S3 com Object Lock por 1 ano.
- **Exportação opcional (fase 3):** cópia por projeto para destino externo (OTLP, Datadog, Axiom), com credencial como segredo nativo.

**Alternativas:** Loki + Prometheus/Mimir (mais peças e mais memória); ClickHouse (poderoso, mais pesado de operar); o próprio agente enviando logs (sem buffer maduro, mais código nosso); OpenTelemetry Collector no lugar do Vector (bom para OTLP, menos maduro para journald e redação).

**Consequências:**

- ✅ Três peças maduras (Vector, VictoriaLogs, VictoriaMetrics), todas de binário único.
- ✅ Painel fora não perde logs nem métricas; só a visualização para.
- ✅ Isolamento entre projetos aplicado pelo painel e pelo tenant do store.
- ❌ A redação por valor exato não pega segredos transformados (por exemplo, em base64); o redator cobre só os casos comuns.
- ❌ Volume de logs nas VMs de controle na fase 1 exige limites e alerta de disco.

**Validar no spike da fase 1:** 1.000 linhas por segundo de um serviço chegando à UI sem travar; segredo impresso por um app aparece redigido; um projeto não consegue ler logs de outro; Vector com destino fora por 1 h não perde linhas.

**Revisar quando:** o volume exigir cluster nos stores, ou os clientes pedirem traces de apps como recurso de produto.

### ADR-030 — Conexões de storage S3 por organização

**Status:** Aceito · Complementa os ADR-014 e ADR-028

**Contexto:** todos os backups (Postgres, volumes) vão para S3. A plataforma é agnóstica de provedor e vendida para várias organizações. Cada organização traz o próprio storage; a plataforma não oferece S3 padrão.

**Decisão:**

- Conexões de storage são recurso da organização: qualquer S3 compatível (AWS S3, Cloudflare R2, Backblaze B2, Wasabi, MinIO, Garage, GCS em modo de compatibilidade).
- Validação ao conectar e periodicamente: gravar, ler, listar e apagar num prefixo de teste; verificar Object Lock, versionamento e região. Falhas e ausências geram erro ou aviso explicativo.
- Object Lock recomendado; a organização pode exigi-lo por política. Sem Object Lock, o painel avisa que o backup pode ser apagado por quem tiver a credencial.
- Credenciais: federação OIDC quando o provedor suporta; senão, chave de acesso como segredo nativo (ADR-019). O painel gera a política mínima (só o bucket e o prefixo, sem `DeleteBucket`).
- Criptografia no cliente: pgBackRest e restic cifram antes de enviar, com chave por projeto guardada como segredo. O provedor do storage nunca lê os dados.
- Prefixo `org/projeto/ambiente/recurso/`. Cada VM só recebe credencial e chave dos recursos que executa.
- Múltiplos destinos por recurso (repositórios do pgBackRest), para cópia em outro provedor (3-2-1).
- Backup obrigatório: banco ou volume gerenciado em ambiente que não seja preview só é criado com uma conexão de storage válida. Previews não têm backup.
- Rotinas de monitoramento: idade do último backup, idade do WAL frente ao RPO, acesso ao destino. O teste semanal de restore lê do destino real.
- Conexão em uso não pode ser removida; o painel lista o que depende dela.
- Backups da própria plataforma (Postgres do painel, Zot, auditoria) usam a conexão de storage da organização operadora, configurada no `scalia init`.

**Alternativas:** S3 padrão oferecido pela plataforma (mais simples no onboarding, mas a plataforma passa a guardar dados de clientes e a responder pelo storage); storage só do operador para todos os clientes.

**Consequências:**

- ✅ Dados de backup ficam na conta de cada cliente e cifrados por nós: boa resposta para LGPD e para soberania de dados.
- ✅ Funciona com qualquer provedor ou on-premise.
- ❌ Onboarding com um passo a mais: conectar storage antes de criar o primeiro banco.
- ❌ Problemas no storage do cliente (credencial revogada, bucket cheio) afetam os backups dele; os alertas precisam ser claros e chegar ao dono.

**Revisar quando:** clientes pedirem storage gerenciado pela plataforma como recurso pago.

### ADR-031 — Gestão de VMs por pools

**Status:** Aceito · Complementa os ADR-021 e ADR-025

**Contexto:** a plataforma é vendida para várias organizações e também usada internamente. Organizações querem capacidade dedicada, usar servidores próprios e restringir onde cada projeto roda (por exemplo, produção só em VMs dedicadas ou só no Brasil). Se o scheduler fosse a única barreira, um painel comprometido poderia colocar o workload de um cliente na VM de outro.

**Decisão:**

- Pool = grupo de VMs com o mesmo papel (ADR-025), provedor e região. Capacidades (KVM, vTPM, disco) continuam por VM (ADR-021).
- Dois donos possíveis:
  - **Plataforma:** criado pelo operador; acesso concedido a todas as organizações, por plano ou a uma organização específica (capacidade dedicada).
  - **Organização:** a organização registra as próprias VMs, de qualquer provedor ou on-premise, com token de uso único (RF-50). Exclusivo dela.
- Restrição em cascata: o operador define os pools que cada organização pode usar; a organização define os que cada projeto pode usar; o projeto ou ambiente escolhe entre os permitidos.
- Pool dedicado nunca recebe workloads de outra organização.
- Defesa em profundidade: o agente recebe a política do seu pool (organizações e projetos permitidos) e recusa réplicas fora dela. Mudança de política de pool exige duplo controle (RF-56) e é auditada.
- Ciclo de vida no painel: registrar, ver papel, capacidades e nota de postura; cordon; drain; manutenção; ondas de patch por pool; descomissionar (drain, revogação do certificado, limpeza do disco).
- Cotas por organização e por pool (CPU, memória, réplicas, storage).
- Região e provedor como atributos do pool, para políticas de residência de dados (por exemplo, LGPD: só Brasil).
- Permissões: pools da plataforma pelo operador; pools da organização por `owner`, `admin` ou pelo papel `infra-admin`.
- Ordem do scheduler: pools permitidos → papel e capacidade → anti-afinidade → recursos disponíveis.

**Alternativas:** um único pool global só com labels (sem exclusividade garantida); um cluster separado por cliente (operação multiplicada); restrição só no scheduler (painel comprometido contornaria).

**Consequências:**

- ✅ Capacidade dedicada e servidores próprios do cliente sem plataforma separada.
- ✅ Isolamento por organização garantido também no agente.
- ✅ Base para cotas, venda de capacidade e residência de dados.
- ❌ O scheduler ganha mais uma dimensão de restrição; erros de configuração podem deixar um projeto sem VM elegível (o painel valida e explica).
- ❌ VMs de clientes em redes deles dependem da conectividade de saída para a malha.

**Revisar quando:** a criação automática de VMs por provedor (fase 4) exigir templates por pool.

### ADR-029 — Postgres gerenciado com Patroni

**Status:** Aceito · Complementa o ADR-014 e altera o failover do ADR-024

**Contexto:** o ADR-014 define uma instância por projeto e ambiente com PITR, sem réplica. Clientes que pagam por alta disponibilidade precisam de failover automático, que deve funcionar com o painel fora (ADR-002). Não usamos Kubernetes, então operators como CloudNativePG não servem.

**Decisão:**

- Banco gerenciado é opcional: o projeto adiciona quando precisa (painel, CLI ou arquivo de config). A detecção sugere o banco, nunca o cria sozinha. Banco externo continua possível via segredo.
- Sem réplica: Postgres + pgBackRest supervisionados pelo systemd, sem Patroni. Não depende do etcd e religa sozinho com a VM, como qualquer réplica de app (ADR-002, RNF-14).
- Com réplica: cluster Patroni. Com uma instância só, o Patroni não ganharia nada e faria o banco depender do etcd para subir como primário após um reinício.
- Ligar réplica: cria um cluster Patroni novo a partir do backup ou por streaming do banco atual, espera a réplica alcançar, faz switchover planejado (segundos sem escrita) e desliga o banco antigo. Desligar réplica faz o caminho inverso. Os dois rodam como workflow longo (ADR-018).
- Por instância: Quadlet com Postgres em imagem própria (reconstruída no CI, assinada, extensões de uma lista aprovada), pgBackRest, `postgres_exporter`, PgBouncer opcional e Patroni quando houver réplica, em runtime `trusted` endurecido (ADR-014).
- Réplicas opcionais por banco:

| Opção       | Réplicas       | Failover                                     | RPO      | RTO                       |
| ----------- | -------------- | -------------------------------------------- | -------- | ------------------------- |
| Padrão      | 0              | Restore PITR em instância nova (sem Patroni) | ≤ 5 min  | ~2 h (depende do tamanho) |
| HA          | 1+ assíncronas | Automático (Patroni)                         | segundos | < 1 min                   |
| HA síncrono | 1+ síncronas   | Automático (Patroni)                         | 0        | < 1 min                   |

- Réplicas sempre em VMs diferentes, dentro dos pools permitidos (ADR-031).
- PITR em todas as opções: pgBackRest com WAL contínuo para a conexão de storage da organização (ADR-030); restore sempre em cluster novo, com validação antes da troca. Com réplica, o backup sai da réplica.
- Endereços: `db.<ambiente>.internal` aponta para a instância única; com réplica, o DNS do agente (ADR-023) consulta a API REST do Patroni e resolve `db` para o líder atual e `db-ro.<ambiente>.internal` para as réplicas, com TTL curto.
- Gerência pelo Core de Dados: criação, classes de tamanho com `postgresql.conf` ajustado, usuários e senhas como segredos, extensões, versão menor por troca de imagem, versão maior em cluster novo (`pg_upgrade` ou restore lógico) com troca após validação. O agente executa só operações fechadas (`db.create`, `db.restore`, `db.switchover`), sem SQL arbitrário vindo do painel.
- DCS: um cluster etcd de 3 nós compartilhado, rodando nas 2 VMs de controle e em 1 VM testemunha pequena só com etcd. Cada cluster Patroni tem usuário etcd com acesso só ao próprio prefixo (RBAC do etcd + mTLS).
- Failsafe: se o etcd cair, o Patroni mantém o primário atual rodando e só suspende o failover.
- O Postgres do próprio painel também passa a ser um cluster Patroni no mesmo etcd, com failover automático no lugar da promoção manual do ADR-024.

**Alternativas:** container comum sem gerência (sem backup testado nem failover); standby com promoção manual (ADR-024 original); Autobase (feito para VMs inteiras); operators de Kubernetes; Neon ou Supabase self-hosted (pesados de operar).

**Consequências:**

- ✅ Failover automático, independente do painel, para quem contratar réplicas.
- ✅ Bancos sem réplica não dependem do etcd nem do plano de controle.
- ✅ Mesmo mecanismo para o banco do painel e o dos clientes.
- ✅ Peças maduras executam o banco; só a automação é nossa.
- ❌ Patroni e etcd são duas peças novas para operar, atualizar e fazer backup (snapshot do etcd).
- ❌ Dois modos de execução do banco, e ligar ou desligar réplica é uma migração (com switchover), não só adicionar um membro.
- ❌ Mais uma VM (testemunha) no plano de controle.
- ❌ Banco em `trusted` divide o kernel com o host, mitigado por pool dedicado (ADR-031) quando a organização exigir.

**Validar no spike:** comportamento do Patroni ao reiniciar com o etcd fora; failsafe com o etcd fora; ligar réplica em banco existente com switchover de poucos segundos; isolamento por prefixo no etcd; backup a partir da réplica com pgBackRest; resolução do líder pelo DNS do agente após failover.

**Revisar quando:** o etcd compartilhado virar gargalo, ou clientes pedirem bancos em escala que exijam outro modelo.

### ADR-032 — Drizzle com Effect para o banco do painel

**Status:** Aceito · Detalha o ADR-003 (Effect) e os ADR-014 e ADR-029 (banco)

**Contexto:** o painel precisa de um ORM tipado para o estado (projetos, releases, auditoria, segredos cifrados). O Effect já é a base do código (ADR-003). A documentação do Drizzle traz integração oficial com Effect via `drizzle-orm/effect-postgres` e `@effect/sql-pg`, e o guia oficial usa a candidata 1.0.0-rc.6. Não confirmei que a estável (0.45.4) tenha essa integração. O `data-model.md` exige migrações reversíveis, e o `drizzle-kit` gera só a subida.

**Decisão:**

- `drizzle-orm` e `drizzle-kit` em **1.0.0-rc.6**, versões exatas (sem `^`), porque a integração com Effect está nessa linha.
- `@effect/sql-pg` **4.1.7** (peer `effect ^4.1.7`, igual ao Effect do projeto), `pg` e `@types/pg` **8.23.1**.
- Conexão por `PgClient.layer({ url })`, com a URL lida de `SCALIA_DB_URL` como `Config.Redacted`. Nenhuma URL no código ou no repositório.
- Consultas e transações são `Effect`s; o Drizzle roda dentro da camada do cliente.
- O schema de tabelas no Drizzle é a fonte da verdade do banco. As regras de validação de entrada ficam no Effect Schema (`packages/domain`). Um teste garante que as duas definições batem nos campos com restrição.
- Migrações: o `drizzle-kit` gera a subida; a descida é escrita à mão, no mesmo diretório, com teste de ida e volta num banco de teste.
- Módulos do Effect 4 marcados como `unstable` na documentação (RPC, CLI, cluster, workflow) podem mudar de API entre versões. Antes de cada alteração, ler a documentação atual da versão fixada.
- Atualizar a versão do Drizzle exige nova checagem: testes de integração, typecheck e revisão das notas da release.

**Alternativas:** `drizzle-orm` 0.45.4 estável com adaptador próprio para `@effect/sql-pg` (mais código nosso); só `@effect/sql-pg`, sem ORM (SQL escrito à mão, sem tipos derivados do schema).

**Consequências:**

- ✅ Um modelo de erro e de dependência (Effect) de ponta a ponta no banco.
- ✅ Tipos do banco derivados do schema, sem SQL solto.
- ❌ Dependência de versão candidata: risco de mudança de API até a versão final.
- ❌ Descida de migração manual: mais trabalho e risco de divergência; mitigado por teste de ida e volta.
- ❌ Duas definições de entidade (Drizzle e Effect Schema) precisam ser mantidas em sincronia.

**Revisar quando:** o `drizzle-orm` lançar versão estável com a integração Effect (trocar a rc pela estável, com nova ADR), ou o `drizzle-kit` passar a gerar migrações reversíveis.

### ADR-033 — Recursos da borda (proxy)

**Status:** Aceito · Complementa os ADR-010 (Caddy), ADR-011 (Cloudflare Tunnel), ADR-025 (borda) e ADR-027 (Cloudflare)

**Contexto:** a borda precisa de controles de acesso e de tráfego configuráveis pelo usuário, como bloquear IPs, limitar requisições e definir cabeçalhos. Eles são pedidos explícitos do produto e reduzem a superfície de ataque dos apps. O Caddy traz boa parte disso nativamente: `remote_ip` e `client_ip` como matchers de IP, `abort`, `request_body max_size`, `header`, `redir`, `forward_auth`. Limite de requisição por IP e por rota vem do módulo `caddy-ratelimit`, que precisa de build com xcaddy (já previsto no ADR-010).

**Decisão:**

- **Bloqueio e permissão de IP por escopo.** Listas de IPs e CIDR (`deny` e `allow`) em quatro níveis: plataforma, organização, projeto e serviço. A regra mais específica tem precedência, e o bloqueio de nível mais alto não pode ser desfeito por nível mais baixo. Um serviço pode ter `allow` restrito (por exemplo, staging só para a VPN da empresa), e nesse caso tudo fora da lista é recusado.
- **IP real do cliente.** Quando há Cloudflare na frente (modos `direct` com proxy ou `tunnel`), a borda usa `client_ip` com a lista de proxies confiáveis (faixas da Cloudflare, atualizadas por rotina). Nunca confia em `X-Forwarded-For` de origem fora dessa lista. Sem essa configuração, o bloqueio por IP veria só o IP da Cloudflare, e a regra seria inútil.
- **Limites de requisição.** Por IP e por rota, com janela deslizante (`caddy-ratelimit`), configuráveis por serviço. Resposta `429` com `Retry-After`. Cobre o RF-34.
- **Tamanho do corpo e timeouts.** Limite de corpo por serviço (padrão de 10 MB) e timeouts de leitura, escrita e cabeçalho.
- **Cabeçalhos.** Cabeçalhos de segurança ligados por padrão (HSTS, `X-Content-Type-Options`, `Referrer-Policy`, remoção de `Server`), e cabeçalhos próprios por serviço (adicionar, trocar, remover).
- **Redirecionamentos e caminhos.** Redirecionamento entre domínio raiz e `www` e entre rotas, e bloqueio por caminho e método (por exemplo, recusar `/.env` e métodos `TRACE`).
- **Autenticação antes do serviço.** `forward_auth` para staging, previews e painel, apontando para o Cloudflare Access (RF-33) ou para o SSO da organização.
- **Como aplica.** A API gera a política como parte do estado desejado de cada borda (ADR-010); o agente aplica pela API admin do Caddy com recarga atômica e sem queda. Toda mudança de regra é auditada (FR-074). Uma regra inválida é recusada antes de chegar à borda, com a causa e a correção.
- **Observabilidade.** Requisições bloqueadas, limitadas e recusadas viram logs no Vector (ADR-028) e métricas por regra.
- **Versão do Caddy.** Última release conferida no GitHub em 27/11/2026: **v2.11.9** (publicada em 05/11/2026). A versão exata é fixada na implementação; a checagem se repete a cada atualização, porque a linha 2.11 recebe correções de segurança.

**Faseamento:**

- **Fase 1:** bloqueio e permissão de IP por escopo; limite de corpo e timeouts; cabeçalhos de segurança; bloqueio por caminho e método; redirecionamentos.
- **Fase 2:** limite de requisição (RF-34); `forward_auth` com Cloudflare Access (RF-33); proxies confiáveis da Cloudflare; regras de cabeçalho com variáveis.
- **Avaliar na Fase 4:** bloqueio por país (depende de base GeoIP com licença) e WAF com conjunto de regras (por exemplo, OWASP CRS com Coraza). Não entram no escopo sem avaliação.

**Alternativas:** proxy próprio em Go ou Node (mais código para manter e para proteger); só bloqueio no firewall do host (não distingue projeto nem serviço, e não funciona atrás da Cloudflare sem IP real); WAF pago de terceiros (dependência externa e custo).

**Consequências:**

- ✅ O usuário controla o acesso sem mexer em infraestrutura.
- ✅ Usa o Caddy e um módulo já previsto; nada de proxy próprio.
- ❌ Bloqueio por IP atrás da Cloudflare depende da lista de proxies confiáveis. Se ela ficar desatualizada, o bloqueio falha.
- ❌ Limite de requisição com `caddy-ratelimit` exige build próprio do Caddy com xcaddy, e o módulo entra na cadeia de atualização de segurança.
- ❌ Mais regras para validar; o painel precisa explicar conflito entre escopos.

**Validado com Caddy v2.11.9 (27/11/2026):**

- Rotas geradas por `packages/edge` passam em `caddy validate`. CIDR inválido (`/99`) é recusado pelo Caddy.
- `POST /load` pela admin API em socket Unix: configuração inválida retorna 400 e a anterior continua servindo.
- Bloqueio por IP derruba a conexão (resposta vazia), e a restauração de uma configuração anterior volta a servir normalmente.

**Revisar quando:** a regra de precedência gerar conflitos frequentes, ou o pedido de WAF passar a ser recorrente.

### ADR-034 — Logs ao vivo sem coletor por VM

**Status:** Aceito · Substitui a coleta de logs do ADR-028

**Contexto:** a plataforma não é dona do código das aplicações dos clientes. Cada aplicação é responsável por registrar os próprios logs. Um coletor por VM (Vector ou OpenTelemetry Collector) só se justificaria para histórico de logs, rótulos por projeto e redação de segredos, e a decisão do time foi não ter histórico de logs de aplicações na Fase 1. O RF-62 pede logs e métricas ao vivo por serviço.

**Decisão:**

- **Logs de aplicações ao vivo:** o agente lê o stdout do container localmente, sob demanda, com buffer limitado e descarte da parte mais antiga quando o buffer enche. Envia pelo stream de `scalia logs -f` apenas para quem tem acesso ao projeto. Nada é armazenado pela plataforma.
- **Sem histórico de logs de aplicações.** A aplicação é responsável por enviar seus logs para onde quiser. Isso remove a premissa de 7 dias de retenção.
- **Redação:** a plataforma não mascara logs de aplicações. Ela redige apenas os próprios logs, pelo evlog.
- **Logs e auditoria da plataforma:** o evlog envia em OTLP direto para o armazenamento (VictoriaLogs), sem coletor.
- **Métricas por réplica:** o agente lê CPU, memória, reinícios e I/O dos cgroups e exporta por OTLP para o VictoriaMetrics, com retenção de 30 dias.
- **Sem Vector, sem OpenTelemetry Collector e sem coletor por VM.** Nenhum dos dois é necessário nesta fase.

**Alternativas:** coletor por VM com histórico de 7 dias (Vector ou OTel Collector, com redação e rótulos); armazenamento central de logs de aplicações via agente (mais peças e mais responsabilidade sobre dados de clientes).

**Consequências:**

- ✅ Sem coletor por VM e sem pipeline para manter.
- ✅ Não guardamos dados de log de clientes.
- ❌ Sem histórico: ao reiniciar um container, o log anterior se perde a menos que a aplicação o envie.
- ❌ Sem redação de segredos em logs de aplicações: é responsabilidade da aplicação.
- ❌ Um app com volume alto de logs pode saturar o buffer ao vivo e perder linhas antigas (o stream mostra o aviso de descarte).
- ❌ A janela de logs do painel existe só na memória. Reiniciar o painel a esvazia, e o agente envia só as linhas novas depois disso.
- ❌ Reiniciar o agente zera a numeração das linhas que ele envia (`fromSeq` e a numeração por réplica começam de novo). O painel numera as linhas que guarda por réplica e não muda com o agente; essa numeração, que é o cursor do `logs.tail`, zera só quando o painel reinicia.
- ❌ Linhas que a janela do agente corta antes do envio, e leituras que o seguidor não consegue mostrar, aparecem no painel como um marcador (`[N log lines are missing before this point ...]`). O número é exato para linhas cortadas; para leituras perdidas é uma contagem de eventos, porque o exec não tem limite superior (`until`) para contar.

**Revisar quando:** clientes pedirem histórico de logs de aplicações como recurso (com retenção configurável e redação), ou o modelo de responsabilidade mudar.

**Atualização (29/11/2026, T079):** as métricas por réplica não vão da VM direto para o VictoriaMetrics. O agent-exec lê os contadores do cgroup da unidade da réplica e o `NRestarts` do systemd (`replica.stats`); o agent-net envia a cada 15 s pelo RPC `agent.metrics`, na mesma conexão mTLS do painel; o painel confere que cada réplica é da VM que enviou e grava no VictoriaMetrics (`/api/v1/import/prometheus`), que fica em loopback no painel. Motivo: o VictoriaMetrics não precisa de credencial na malha, e uma VM não consegue gravar a série de outra. O formato é texto Prometheus, não OTLP.

### ADR-035 — Registries externos

**Status:** Aceito · Estende o ADR-008 (imagens assinadas) e o ADR-026 (Zot)

**Contexto:** clientes usam imagens de registries externos (Docker Hub, GHCR, ECR, GCR, ACR, Harbor) e precisam de imagens de terceiros, como bancos. O ADR-008 exige que só imagem assinada rode, e não temos como assinar imagem de terceiro. O Openship resolve digest de tag pela API do Registry v2, com pull anônimo ou token, e falha suavemente para registries privados. Isso é útil para detectar tag que mudou de lugar, mas não garante integridade.

**Decisão:**

- **Conexões de registry por organização**, no mesmo modelo das conexões de storage (ADR-030). Tipos: Docker Hub, GHCR, ECR, GCR, ACR, Harbor e registries próprios. Credenciais são segredo nativo (ADR-019) e nunca aparecem em texto puro.
- **Modo padrão: importar.** A imagem externa é resolvida por digest, passa por scan (Trivy) e SBOM, é assinada pelo CI da organização e publicada no Zot (ADR-026). O runtime puxa só do Zot. Funciona com qualquer registry externo.
- **Modo de confiança direta (Fase 2, opt-in por política da organização).** O runtime puxa do registry externo somente se a imagem tiver assinatura cosign verificável por uma chave de publicador que a organização confia. Sem assinatura válida, a imagem é recusada com causa e correção.
- **Regras nos dois modos:**
  - Deploy sempre por digest. A tag é resolvida uma vez no deploy e o digest fica gravado na release.
  - O detector de atualização compara o digest atual da tag com o que está rodando e avisa quando a tag mudou.
  - URL de registry passa pela mesma validação de SSRF dos domínios. Endereço privado só é aceito dentro da malha WireGuard (ADR-023).
  - Nenhum modo permite imagem sem assinatura válida em execução.

**Alternativas:** só importar, sem modo direto (mais simples, mas força reimportar toda imagem de terceiro); confiança direta sem verificação (viola o ADR-008); usar o Openship como cliente de registry (ele não verifica assinatura).

**Consequências:**

- ✅ Qualquer registry externo pode ser usado como fonte.
- ✅ O padrão mantém o ADR-008 sem exceção.
- ❌ Importar exige o pipeline de scan e assinatura no CI, que depende do builder da Fase 3 para ser automático.
- ❌ O modo direto (Fase 2) amplia o ADR-008: passa a admitir imagem de terceiro em execução, desde que assinada por uma chave confiada pela organização.

**Revisar quando:** o modo direto for usado com frequência, ou surgir padrão de atestação (SLSA) que substitua a confiança por chave.

### ADR-036 — Autenticação com Better Auth

**Status:** Aceito · Substitui o desenho próprio de identidade (T047 e T048 do plano)

**Contexto:** a plataforma precisa de login por SSO, segundo fator, login da CLI sem senha, organizações com membros e papéis, e chaves de API com expiração e armazenamento por hash. Escrever isso do zero é risco de segurança. A decisão anterior previa tabelas próprias de usuário, membro e token de API, o que duplicaria a identidade.

**Decisão:**

- **Better Auth** (versão estável fixada, hoje 1.7.28) como única fonte de identidade: usuários, sessões, contas SSO e segundo fator.
- **Plugins:**
  - `deviceAuthorization` para o login da CLI (`scalia login`): o usuário aprova no navegador e a CLI recebe um token de sessão;
  - `twoFactor` para o segundo fator obrigatório (RF-02);
  - `organization` com controle de acesso dinâmico, para membros e papéis. Os papéis do PRD (owner, admin, deployer, viewer, secret-reader) viram papéis da organização, e o mapa de ações de `authz/procedures.ts` continua sendo a regra de decisão;
  - `apiKey` para tokens de API com expiração obrigatória (RF-04); a chave fica guardada por hash.
- **Persistência:** adaptador Drizzle com PostgreSQL. As tabelas de identidade são geradas pelo Better Auth. As nossas tabelas `user`, `member` e `api_token` são substituídas.
- **Sessão da CLI:** o token devolvido pelo fluxo de dispositivo é uma sessão do Better Auth, não um token OAuth. Por isso o plugin `bearer` é necessário para as requisições da CLI.
- **Autorização continua nossa:** o Better Auth diz quem é o usuário e qual é o seu papel; a decisão de permitir ou negar uma ação continua em `authz/procedures.ts`, com negação por padrão e registro na auditoria.

**Alternativas:** OIDC próprio com biblioteca genérica (mais código nosso para revisar); Auth.js (menos cobertura de organizações e de chaves); provedor externo como Clerk (dependência de serviço de terceiros e de dados de usuário fora da plataforma).

**Consequências:**

- ✅ Menos código de autenticação para nós revisarmos.
- ✅ Organizações, 2FA e chaves de API já existem, testados pela comunidade.
- ❌ Dependência nova no caminho crítico de login: uma falha no Better Auth bloqueia acesso. Mitigação: versão fixada e testes de login.
- ❌ As tabelas de identidade mudam de forma com as versões do Better Auth; migrações passam a seguir o schema gerado.

**Revisar quando:** a versão estável tiver mudança incompatível na API de organizações ou de chaves de API.

### ADR-037 — Hosts agnósticos ao sistema operacional

**Status:** Aceito · Substitui o ADR-006 (decisão do desenvolvedor em 2026-11-29: "devemos ser agnósticos ao sistema operacional, só vamos ter nosso agente")

**Contexto:** o ADR-006 previa uma imagem bootc própria para toda VM. Isso amarrava o operador a uma distribuição, exigia o pipeline da imagem e transformava cada atualização do SO numa troca de imagem. O operador já administra o SO das próprias VMs.

**Decisão:**

- Nenhuma imagem de SO. O agente é instalado em qualquer host Linux com systemd por `packaging/agent/install.sh`: o `agent-exec` como binário no host (root, lista fechada de operações) e o `agent-net` e o Caddy da borda como serviços Podman (Quadlet), a partir de imagens por digest. O plano de controle segue o mesmo modelo (`packaging/control/install.sh`).
- O SO é informado só para exibição (distribuição, versão, kernel). Atualizar o SO ou o kernel não é drift.
- O instalador verifica as ferramentas do host antes de mudar qualquer coisa e nomeia o pacote de cada uma.

**Consequências:**

- ✅ O operador escolhe a distribuição (validado em Ubuntu 24.04, Ubuntu 26.04 e Debian 13) e atualiza o SO como quiser.
- ✅ Sem pipeline de imagem de SO.
- ❌ Sem rollback atômico do SO; a versão do Podman e do gVisor varia por host (o Podman 4.9 exigiu tamanho explícito no `UserNS=auto`).

### ADR-038 — Um painel ativo por vez

**Status:** Aceito · Refina o ADR-024 (que previa painel ativo-ativo)

**Contexto:** com os dois painéis ativos, uma operação pedida num painel não chegava ao agente ligado no outro (o hub de agentes fica na memória do processo), e o trabalho de fundo (renovações, retomada de deploys, restores) rodaria duas vezes.

**Decisão:** só serve o painel que tem um lock consultivo do Postgres numa sessão própria; o outro espera sem escutar e assume quando a sessão do lock termina. O painel ativo confere a cada 5 s que a sessão ainda tem o lock e encerra o processo quando não tem. O proxy de cada nó de controle leva ao painel ativo pelo site interno mTLS do outro nó (`CN=panel-peer`), mantendo o assunto do certificado do agente.

**Alternativas:** hub de agentes compartilhado pelo Postgres com os dois painéis ativos (mais código, e o trabalho de fundo ainda precisaria de eleição); IP virtual (keepalived), que muitas nuvens não oferecem.

**Consequências:**

- ✅ Um hub e um trabalho de fundo por vez; os agentes e a CLI usam um único endereço.
- ❌ A troca de painel leva cerca de 20 s (validado em OrbStack) e reinicia as conexões dos agentes.

