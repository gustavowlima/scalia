# PRD — PaaS seguro self-hosted

Nov 27, 2026 · @Beyond the Bytes

## Resumo

Vamos construir um PaaS self-hosted que dá aos times a experiência de deploy de uma Vercel ou Railway, rodando em VMs próprias, com isolamento real entre projetos e segurança verificável das máquinas. A arquitetura técnica está no documento de arquitetura; as decisões, no documento de ADRs.

### Problema

- **PaaS self-hosted populares isolam mal.** Coolify, Dokploy e similares rodam apps como containers comuns, com kernel compartilhado, e o painel tem acesso equivalente a root em todos os servidores. Em 2026, ambos tiveram falhas críticas exploradas por usuários de baixo privilégio.
- **Kubernetes resolve isolamento, mas custa caro para operar** e não cobre postura de segurança nem patches das VMs.
- **Ninguém junta as três coisas:** deploy simples, isolamento por projeto (sandbox ou microVM) e gestão de segurança das VMs (postura, patches, rollback).

### Proposta

- Deploy por git push, Dockerfile ou Compose, com detecção automática e sem arquivo de config obrigatório.
- Cada projeto escolhe o nível de isolamento: gVisor (padrão), microVM (Kata ou libkrun, só em VMs com KVM) ou VM dedicada.
- VMs com SO imutável, nota de segurança, patches em ondas com rollback automático.
- Se o painel cair, os apps continuam no ar.

### Para quem

Times de produto e agências que hospedam apps próprios e de clientes, e times de plataforma que precisam oferecer um PaaS interno com exigências de segurança e compliance (LGPD, auditoria).

## Objetivos e métricas de sucesso

As prioridades são, nesta ordem: segurança, robustez, experiência do desenvolvedor.

### Objetivos

1. **Isolamento real por projeto:** nenhum app consegue alcançar outro projeto, o host ou o painel.
2. **Painel sem poder de root:** um painel comprometido não executa código arbitrário nos hosts.
3. **VMs sempre atualizadas e verificáveis:** patches automáticos com rollback e nota de segurança visível.
4. **Apps no ar mesmo com o painel fora.**
5. **Do repositório ao app no ar em minutos,** sem arquivo de configuração obrigatório.

### Não objetivos (por enquanto)

- Substituir Kubernetes para workloads de grande escala ou com operators complexos.
- Edge global ou multi-região com roteamento por latência.
- Hospedagem de e-mail, DNS autoritativo ou CDN própria.
- Provider Proxmox e criação automática de VMs por capacidade (fase 4).
- Marketplace de templates de apps de terceiros.
- Épico comercial (E8, futuro): billing e medição de uso, planos e limites, cadastro de organizações (self-service ou convite), termos e LGPD como operador de dados de clientes. Necessário antes da venda externa.

### Métricas de sucesso

| Métrica                                                    | Meta                                 | Como medir                               |
| ---------------------------------------------------------- | ------------------------------------ | ---------------------------------------- |
| Tempo do primeiro deploy (repo conectado → app no ar)      | ≤ 10 min                             | Evento de conexão até primeiro health OK |
| Tempo de um deploy típico                                  | ≤ 3 min (p50)                        | Push até tráfego na release nova         |
| Disponibilidade de apps com 2+ réplicas                    | 99,9% ao mês                         | Monitoramento externo                    |
| VMs com patch crítico aplicado                             | 100% em até 72 h da correção na base | Core de Segurança                        |
| Nota média de postura das VMs                              | ≥ 90/100                             | Scans OpenSCAP + Lynis                   |
| Restores de backup testados com sucesso                    | 100% semanal                         | Job de teste de restore                  |
| Deploys com rollback automático bem-sucedido quando falham | ≥ 99%                                | Workflows de deploy                      |
| Incidentes de escape de isolamento                         | 0                                    | Auditoria e testes de intrusão           |

As metas são iniciais e serão revisadas depois do primeiro trimestre de uso real.

## Personas e jornadas

Quatro perfis usam a plataforma; o desenvolvedor é o mais frequente, e o administrador de plataforma é quem decide a adoção.

| Persona                         | Quer                                               | Dor atual                                                                    |
| ------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------- |
| Desenvolvedor                   | Subir e atualizar apps sem aprender infraestrutura | Configurar Docker, proxy, TLS e banco toma tempo; erros de deploy são opacos |
| Admin de plataforma             | Oferecer PaaS interno seguro e auditável           | Coolify/Dokploy não isolam; Kubernetes exige um time dedicado                |
| Responsável por segurança       | Provar que VMs e apps estão corrigidos e isolados  | Sem visão de postura, patches manuais, sem trilha de auditoria               |
| Cliente final (agência ou SaaS) | Ter seus apps separados dos de outros clientes     | Compartilha host e kernel com terceiros                                      |

### Jornadas principais

1. **Primeiro deploy (dev):** conecta o repositório → a plataforma detecta Dockerfile, Compose ou linguagem → mostra o plano (serviços, portas, banco sugerido) → deploy → URL com TLS.
2. **Deploy do dia a dia (dev):** push → build isolado → rolling deploy → se o health falhar, rollback automático e erro explicado.
3. **Preview de PR (dev):** abre PR → ambiente com subdomínio próprio e banco de seed → fecha PR → ambiente destruído.
4. **Incidente (dev):** vê logs e métricas ao vivo → rollback em um clique para a release anterior.
5. **Adicionar VM (admin):** cria VM pelo provider ou instala o agente numa VM existente → VM aparece com capacidades e nota de segurança → passa a receber réplicas.
6. **Onda de patch (admin):** nova imagem do SO → canário → ondas com drain automático → relatório; falha gera rollback e pausa.
7. **Auditoria (segurança):** exporta quem fez cada deploy, leitura de segredo e exec, mais a postura de cada VM no período.
8. **Restore (dev ou admin):** escolhe o momento → PITR em instância nova → valida → troca.

## Requisitos funcionais

Prioridade: P0 = obrigatório na fase indicada, P1 = importante, P2 = desejável. Fase conforme o roadmap da arquitetura (1 Fundação, 2 Segurança, 3 DX, 4 Escala).

### E1 — Projetos, ambientes e acesso

| ID    | Requisito                                                                      | Prioridade | Fase |
| ----- | ------------------------------------------------------------------------------ | ---------- | ---- |
| RF-01 | Hierarquia organização → projeto → ambiente → serviço                          | P0         | 1    |
| RF-02 | Login com SSO (OIDC) e 2FA                                                     | P0         | 1    |
| RF-03 | RBAC por organização e projeto (owner, admin, deployer, viewer, secret-reader) | P0         | 1    |
| RF-04 | Tokens de API com escopo e expiração                                           | P0         | 1    |
| RF-05 | Auditoria de toda ação, exportável                                             | P0         | 2    |
| RF-06 | Cotas por projeto (CPU, memória, réplicas, storage)                            | P0         | 2    |

### E2 — Build e deploy

| ID    | Requisito                                                  | Prioridade | Fase |
| ----- | ---------------------------------------------------------- | ---------- | ---- |
| RF-10 | Deploy por imagem de container (digest)                    | P0         | 1    |
| RF-11 | Rolling deploy com health check e rollback automático      | P0         | 1    |
| RF-12 | Rollback manual para qualquer release retida               | P0         | 1    |
| RF-13 | Git push com build isolado (Dockerfile, Containerfile)     | P0         | 3    |
| RF-14 | Detecção zero-config (Railpack) e monorepo                 | P1         | 3    |
| RF-15 | Importação de Compose com tradução e política de segurança | P0         | 3    |
| RF-16 | Jobs de migration antes do deploy                          | P1         | 3    |
| RF-17 | Previews por PR com TTL                                    | P1         | 3    |
| RF-18 | Blue-green e canary                                        | P1         | 4    |
| RF-19 | Serviços `worker`, `cron` e `job`                          | P1         | 3    |

### E3 — Runtime, isolamento e escala

| ID    | Requisito                                                                                                                                                                 | Prioridade | Fase |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---- |
| RF-20 | Nível de isolamento por serviço: `sandbox` (gVisor, padrão)                                                                                                               | P0         | 1    |
| RF-21 | Rede isolada por projeto e ambiente, com saída para faixas privadas bloqueada                                                                                             | P0         | 1    |
| RF-22 | Limites por réplica (CPU, memória, PIDs, disco, I/O, rede) e classes de recurso                                                                                           | P0         | 1    |
| RF-23 | Réplicas espalhadas entre VMs, com `min_available`                                                                                                                        | P0         | 4    |
| RF-24 | Autoscaling por CPU, requisições, latência ou fila                                                                                                                        | P1         | 4    |
| RF-25 | Níveis `microvm` (Kata ou libkrun) e `dedicated` (VM própria), com detecção de KVM pelo agente e recusa explicativa quando não houver VM capaz; nunca rebaixa em silêncio | P1         | 4    |
| RF-26 | Recurso `docker` dentro do serviço (DinD, Testcontainers, runners de CI), só em `microvm` ou `dedicated`                                                                  | P2         | 4    |

### E4 — Rede e domínios

| ID    | Requisito                                                                                                                                                       | Prioridade | Fase |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---- |
| RF-30 | Subdomínio automático com TLS por ambiente                                                                                                                      | P0         | 1    |
| RF-31 | Domínio próprio com verificação de posse e TLS automático                                                                                                       | P0         | 1    |
| RF-32 | Exposição via Cloudflare Tunnel (modo `tunnel`)                                                                                                                 | P1         | 2    |
| RF-33 | Proteção por Cloudflare Access para staging, previews e painel                                                                                                  | P1         | 2    |
| RF-34 | Limite de requisições por IP e por rota, com resposta 429 (ex-"rate limit por projeto") | P1 | 2 |
| RF-35 | DNS interno entre serviços do mesmo ambiente                                                                                                                    | P0         | 1    |
| RF-36 | Conexão entre projetos da mesma organização: serviço e porta específicos, aprovada pelos dois lados, auditada e revogável; previews nunca conectam com produção | P1         | 2    |
| RF-37 | Integração com Cloudflare: conectar conta com token de escopo mínimo, escolher zona e host, DNS e TLS automáticos, sem tocar registros do usuário               | P1         | 2    |
| RF-38 | Bloqueio e permissão de IP e CIDR por plataforma, organização, projeto e serviço, com precedência definida e IP real do cliente atrás da Cloudflare | P1 | 2 |
| RF-39 | Controles da borda por serviço: limite de tamanho do corpo, timeouts, cabeçalhos de segurança e próprios, redirecionamentos, bloqueio por caminho e método | P1 | 2 |

### E5 — Segredos e dados

| ID    | Requisito                                                                                                                                                                                                                          | Prioridade | Fase            |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | --------------- |
| RF-40 | Segredos com escopo, versão, entrega como arquivo e redação em logs                                                                                                                                                                | P0         | 1               |
| RF-41 | Ver valor de segredo só com permissão e 2FA recente, auditado                                                                                                                                                                      | P0         | 2               |
| RF-42 | Postgres gerenciado opcional por ambiente; réplicas opcionais com failover automático (Patroni só quando há réplica)                                                                                                               | P0         | 1 (réplicas: 2) |
| RF-43 | Backup contínuo com PITR, imutável e criptografado                                                                                                                                                                                 | P0         | 1               |
| RF-44 | Teste semanal automático de restore                                                                                                                                                                                                | P0         | 3               |
| RF-45 | Restore para instância nova e clone para preview com mascaramento                                                                                                                                                                  | P1         | 3               |
| RF-46 | Volumes gerenciados com backup (restic)                                                                                                                                                                                            | P1         | 3               |
| RF-47 | Outros bancos gerenciados (MySQL/MariaDB, cache compatível com Redis, documentos compatível com MongoDB), adiados; escolha considera licença para venda como serviço (Redis AGPL/RSAL, MongoDB SSPL; candidatos Valkey e FerretDB) | P2         | 4               |
| RF-48 | Segredos por referência a secret manager externo (AWS, GCP, Azure, Vault/OpenBao, Infisical, Doppler), com federação OIDC                                                                                                          | P1         | 2               |
| RF-49 | Conexões de storage S3 por organização (qualquer S3 compatível), com validação, política mínima gerada, criptografia no cliente, múltiplos destinos e monitoramento; banco ou volume fora de preview exige conexão válida          | P0         | 1               |

### E6 — VMs, postura e patches

| ID    | Requisito                                                                                                                                             | Prioridade | Fase |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---- |
| RF-50 | Registro de VM por token de uso único (provider ou VM existente)                                                                                      | P0         | 1    |
| RF-51 | SO imutável (bootc) com agente embutido                                                                                                               | P0         | 1    |
| RF-52 | Scans de postura (OpenSCAP, Lynis, Trivy) e nota por VM                                                                                               | P0         | 2    |
| RF-53 | Políticas: VM abaixo da nota sai do scheduling; desvio de imagem isola a VM                                                                           | P0         | 2    |
| RF-54 | Patch do SO em ondas com drain e rollback automático                                                                                                  | P0         | 2    |
| RF-55 | Imagens assinadas obrigatórias, com SBOM e scan                                                                                                       | P0         | 2    |
| RF-56 | Duplo controle para exec e ações sensíveis                                                                                                            | P1         | 2    |
| RF-57 | Gestão de VMs no painel por pools: registrar, cordon, drain, manutenção, descomissionar; papel, capacidades e nota por VM                             | P0         | 1    |
| RF-58 | Pools da plataforma e da organização (servidores próprios), com restrição em cascata organização → projeto → ambiente e política verificada no agente | P0         | 2    |
| RF-59 | Cotas por organização e por pool; região e provedor do pool para residência de dados                                                                  | P1         | 2    |

### E7 — Experiência do desenvolvedor

| ID    | Requisito                                                                   | Prioridade | Fase |
| ----- | --------------------------------------------------------------------------- | ---------- | ---- |
| RF-60 | Painel web (React 19, Tailwind, TanStack Router, Effect RPC)                | P0         | 1    |
| RF-61 | CLI `scalia` (deploy, logs, status, scale, rollback, env)                     | P0         | 3    |
| RF-62 | Logs ao vivo por serviço (sem histórico de logs de aplicações) e métricas por réplica |  P0         | 1    |
| RF-63 | `platform.config.ts` ou `.json` opcional, com exportação a partir do painel | P1         | 3    |
| RF-64 | Servidor MCP com o mesmo RBAC e auditoria                                   | P1         | 3    |
| RF-65 | Mensagens de erro que explicam a causa e a correção                         | P0         | 1    |
| RF-66 | Conexões de registry externo por organização (Docker Hub, GHCR, ECR, GCR, ACR, Harbor). Padrão: importar com scan, SBOM e assinatura para o Zot; confiança direta só com assinatura verificável (Fase 2) | P1 | 2 |

## Requisitos não funcionais

Os requisitos de segurança são bloqueantes: nenhuma fase é liberada se algum deles regredir.

### Segurança

| ID     | Requisito                                                                                                                                             |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| RNF-01 | Painel sem root, SSH ou socket de runtime nos hosts; agente com conexão de saída e lista fechada de operações                                         |
| RNF-02 | Agente com separação de privilégios (`agent-net` sem privilégios, `agent-exec` mínimo)                                                                |
| RNF-03 | Identidade por VM com certificado de 24 h, revogável na hora                                                                                          |
| RNF-04 | Só imagens assinadas rodam (pelo CI na fase 1, pelo builder a partir da fase 3); verificação no agente; chave de assinatura nunca no painel           |
| RNF-05 | Nenhuma string de usuário vira comando de shell em nenhum componente                                                                                  |
| RNF-06 | Segredos com envelope encryption (KEK selada no TPM do host do painel, com backup dividido offline), nunca em claro no banco nem em camadas de imagem |
| RNF-09 | Sem Docker Engine nem socket de runtime nos hosts; réplicas com `UserNS=auto`, SELinux MCS, seccomp e capabilities zeradas                            |
| RNF-07 | Painel com CSP estrita, cookies `HttpOnly` e `SameSite=Strict`, proteção CSRF                                                                         |
| RNF-08 | Teste de intrusão externo antes do lançamento e a cada versão maior                                                                                   |

### Disponibilidade e dados

| ID     | Requisito                                                                                                                           |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| RNF-10 | Apps com 2+ réplicas e 2+ bordas: 99,9% ao mês                                                                                      |
| RNF-11 | Painel: 99,5% ao mês na fase 1; queda do painel não afeta tráfego                                                                   |
| RNF-12 | Bancos gerenciados: RPO ≤ 5 min (WAL contínuo); com réplica, RTO < 1 min por failover automático; sem réplica, RTO por restore PITR |
| RNF-13 | Restore do painel em ≤ 30 min, testado mensalmente                                                                                  |
| RNF-14 | VM reinicia os apps sem o painel (reconciler local e segredos selados)                                                              |

### Desempenho

| ID     | Requisito                                                             |
| ------ | --------------------------------------------------------------------- |
| RNF-20 | Deploy típico (imagem pronta) em ≤ 60 s até o tráfego trocar          |
| RNF-21 | Painel: primeira carga ≤ 2 s em conexão 4G; navegação ≤ 200 ms        |
| RNF-22 | Stream de logs sem travar a UI com 1.000 linhas por segundo           |
| RNF-23 | Overhead do gVisor medido por tipo de app e publicado na documentação |
| RNF-24 | Um painel gerencia até 50 VMs e 1.000 réplicas na fase 4              |

### Operação e observabilidade

| ID     | Requisito                                                                       |
| ------ | ------------------------------------------------------------------------------- |
| RNF-30 | Métricas, logs e traces dos componentes da plataforma com OpenTelemetry         |
| RNF-31 | Toda operação longa (deploy, patch, restore) retomável após reinício do painel  |
| RNF-32 | Operações idempotentes; reenvio nunca aplica duas vezes                         |
| RNF-33 | Compatibilidade entre painel e a versão anterior do agente durante atualizações |
| RNF-34 | Monitoramento externo do painel, fora da plataforma                             |

### Compliance

- Trilha de auditoria retida por 1 ano, exportável.
- Mascaramento de dados pessoais em clones para preview (LGPD).
- Perfil CIS aplicado e verificado nas VMs.

## Escopo do MVP e critérios de aceite

O MVP é a Fase 1 (Fundação): um time interno consegue fazer deploy por imagem, com isolamento gVisor, TLS, segredos, Postgres com backup e logs ao vivo, em VMs com SO imutável.

### Dentro do MVP

- RF-01 a RF-04, RF-10 a RF-12, RF-20 a RF-22, RF-30, RF-31, RF-35, RF-40, RF-42, RF-43, RF-49, RF-50, RF-51, RF-57, RF-60, RF-62, RF-65.
- RNF-01 a RNF-07, RNF-09, RNF-11, RNF-12, RNF-14, RNF-31, RNF-32.

### Fora do MVP

- Git push e build (fase 3), autoscaling e múltiplas VMs com anti-afinidade (fase 4), `microvm` e VM dedicada (fase 4), Cloudflare Tunnel (fase 2).

### Critérios de aceite por fase

| Fase          | Portão (precisa ser verdade para liberar a próxima)                                                                                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 · Fundação  | Deploy ponta a ponta de 3 apps internos; tráfego estável por 24 h com o painel desligado; VM reiniciada religa os apps sem o painel; restore PITR do Postgres testado                                     |
| 2 · Segurança | Onda de patch canário com rollback automático validado; imagem não assinada é recusada pelo agente; teste de escape entre projetos falha; nota média de postura ≥ 90                                      |
| 3 · DX        | Projeto real migrado sem arquivo de config; Compose com bind mount é recusado com erro claro; primeiro deploy por git push em ≤ 10 min; teste semanal de restore rodando                                  |
| 4 · Escala    | Serviço com 3 réplicas em 3 VMs sobrevive à queda de 1 VM sem erro visível; autoscaler sobe e desce sem oscilar em teste de carga; `microvm` roda em VM com KVM e é recusado com erro claro em VM sem KVM |

### Definição de pronto (toda funcionalidade)

- Testes unitários com Layers em memória e teste de integração em VM efêmera.
- Erros tipados com mensagem que explica causa e correção.
- Ações registradas na auditoria.
- Documentação de uso e de operação atualizada.

## Premissas, riscos e perguntas em aberto

### Premissas

- O time domina TypeScript; Bun + Effect serão usados em todo o código próprio.
- As VMs suportam a imagem bootc (CentOS Stream ou AlmaLinux); KVM aninhado só é exigido para o nível `microvm`.
- Cada organização traz o próprio storage S3 compatível para backups; a plataforma não oferece storage padrão.
- Os primeiros usuários são times internos; clientes externos entram a partir da fase 3.

### Dependências

| Dependência                             | Uso                                         | Plano B                                                  |
| --------------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| Podman, Quadlet, gVisor                 | Runtime                                     | — (base da arquitetura)                                  |
| Kata ou libkrun                         | Nível `microvm` (fase 4)                    | containerd no host só para `microvm`, sem socket exposto |
| bootc                                   | SO imutável                                 | Ubuntu com updates automáticos, sem rollback atômico     |
| Caddy                                   | Proxy e TLS                                 | HAProxy + certbot                                        |
| TPM do host do painel (`systemd-creds`) | Selar a KEK e a CA intermediária            | Arquivo `0400` em disco LUKS, com risco documentado      |
| Effect (RPC)                            | Contratos                                   | —                                                        |
| DBOS                                    | Rotinas e workflows longos (fase 2+)        | Fila no Postgres com `SKIP LOCKED`                       |
| Cloudflare                              | Modo `tunnel` e Access                      | Modo `direct`                                            |
| VictoriaLogs, VictoriaMetrics | Logs e métricas da plataforma | Loki + Prometheus |
| Patroni + etcd                          | Failover dos bancos gerenciados e do painel | Standby com promoção manual                              |
| Zot                                     | Registry de imagens                         | Distribution                                             |

### Riscos

| Risco                                                              | Impacto                                | Mitigação                                                                                 |
| ------------------------------------------------------------------ | -------------------------------------- | ----------------------------------------------------------------------------------------- |
| Escopo de um orquestrador próprio                                  | Atraso                                 | Fases curtas com portões, simulação de cluster                                            |
| Overhead do gVisor em apps de I/O intenso                          | Apps lentos                            | Benchmark na fase 1; nível `trusted` só para infraestrutura                               |
| DBOS sem suporte confirmado a Bun                                  | Retrabalho na fase 2                   | Spike antes da fase 2; interface `DurableExecutor`; fallback para fila no Postgres        |
| Invasão do host do painel expõe a KEK                              | Vazamento de todos os segredos nativos | Host dedicado bootc mínimo, sem SSH, KEK no TPM, KEK externa opcional por organização     |
| Suporte do Kata ao Podman incerto                                  | Atraso do nível `microvm`              | Spike Kata × libkrun na fase 4; containerd como plano B                                   |
| Quadlet + gVisor + `UserNS=auto` + SELinux sem validação conhecida | Bloqueio da fase 1                     | Primeiro item do spike da fase 1                                                          |
| Adoção: devs acharem o isolamento restritivo                       | Resistência                            | Erros que explicam, documentação de migração do Compose                                   |
| Dependência da Cloudflare no modo `tunnel`                         | Queda dos apps nesse modo              | Modo `direct` de reserva para apps críticos                                               |
| Redação de logs não pega segredos transformados                    | Vazamento de segredo em log            | Padrões genéricos + valor exato; orientar a não logar segredos; revelação de log auditada |

### Perguntas em aberto

- [x] A plataforma será só interna ou também vendida? **Ambos:** uso interno e produto vendido. Exige multi-tenancy entre organizações, cotas, billing e dependências sem licença restritiva (BSL descartada).
- [x] Qual provider de VMs entra primeiro? **Agnóstico:** nenhuma dependência de um provedor; LB, KMS e vTPM do provedor só como opcionais, sempre com fallback.
- [x] Política de CVE crítica: **avisar.** O deploy segue, com alerta visível no painel, na release e na auditoria.
- [x] Effect RPC também no protocolo do agente? **Sim** (ADR-009 aceito).
- [ ] Metas de SLO e de métricas aprovadas pelo time? (inclui RTO do painel e dos bancos gerenciados)
- [ ] Quem são os 3 apps internos do portão da fase 1?
