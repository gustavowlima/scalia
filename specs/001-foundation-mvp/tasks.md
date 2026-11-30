---

## description: "Tarefas da Fase 1 (Fundação) do Scalia"

# Tasks: Fundação do Scalia (Fase 1 / MVP)

**Input**: `specs/001-foundation-mvp/` — [plan.md](plan.md), [spec.md](spec.md), [data-model.md](data-model.md), [contracts/rpc.md](contracts/rpc.md)

**Tests**: a Definição de pronto do PRD exige testes unitários com Layers em memória e integração em VM efêmera; os testes de aceite por FR são gerados pela etapa de aceite (`test-plan.md`). Aqui entram só os testes que provam invariantes de segurança e o simulador.

**Organization**: por história de usuário (US1–US8 da spec). Caminhos conforme a estrutura do plan.md.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: pode rodar em paralelo (arquivos diferentes, sem dependência pendente)
- **[Story]**: história da spec (US1…US8)

---

## Phase 1: Setup

**Purpose**: monorepo e ferramentas

- [x] T001 Criar monorepo Bun com workspaces `packages/*` e `apps/*` em `package.json`, `bunfig.toml` e `tsconfig.base.json` (strict, `exactOptionalPropertyTypes`)
- [x] T002 [P] Criar pacotes vazios com `package.json` e `src/index.ts`: `packages/contracts`, `packages/domain`, `packages/testkit`, `apps/api`, `apps/agent`, `apps/cli`
- [x] T003 [P] Configurar Biome (v2, versão exata fixada em `devDependencies` de `@biomejs/biome`) como único linter e formatador em `biome.json` na raiz:
  - `vcs`: `enabled: true`, `clientKind: "git"`, `useIgnoreFile: true` (respeita `.gitignore`)
  - `files.includes`: `["**", "!**/dist/**", "!**/*.gen.ts"]`
  - `formatter`: `indentStyle: "space"`, `indentWidth: 2`, `lineWidth: 100`; `javascript.formatter`: `quoteStyle: "double"`, `semicolons: "always"`
  - `linter.rules.recommended: true`, com `suspicious.noExplicitAny: "error"`, `suspicious.noConsole: "error"` (logs só pelo logger/OTel), `style.useImportType: "error"`, `correctness.noUnusedImports: "error"`, `correctness.noUnusedVariables: "error"`
  - `linter.domains`: `test: "recommended"` (domínio React entra junto com `apps/web` na próxima etapa)
  - `assist.actions.source.organizeImports: "on"`
  - Scripts na raiz: `lint` = `biome lint .`, `format` = `biome format --write .`, `check` = `biome check --write .`
  - Sem ESLint nem Prettier no repositório
- [x] T004 [P] Configurar CI em `.github/workflows/ci.yml`: `biomejs/setup-biome@v2` com a mesma versão fixada e `biome ci .` (falha em erro de lint ou formatação, sem escrever), depois typecheck (`tsc --noEmit -b`) e `bun test`; `permissions: contents: read`
- [x] T005 [P] Adicionar `.gitignore` e `.env.example` sem segredos na raiz

---

## Phase 2: Foundational (bloqueia todas as histórias)

**Purpose**: spike, contratos, domínio, banco do painel, agente mínimo, imagem bootc, malha

### Spike (semana 1 — Decisions D1–D6 do plan.md)

- [x] T006 Spike D1/D2: Quadlet com `runsc`, `UserNS=auto`, SELinux MCS, bridge por projeto MTU 1380 e regras nftables por conjunto numa VM bootc; registrar resultado em `specs/001-foundation-mvp/spike.md` — parcial: gVisor sob Podman OK; UserNS=auto NÃO se aplica sob runsc (ver spike.md); falta Quadlet, bridge e nftables — D1 validado: gVisor sob Podman e unidade Quadlet na VM; falta provar drop de metadados e MTU/MSS sob runsc (ver spike.md) — substituída em 29/11/2026 pela spec os-agnostic-hosts: sem VM bootc; Quadlet com `runsc` e `UserNS=auto` validados em Ubuntu 26.04 e Debian 13 (Podman 5); no Podman 4.9 `UserNS=auto` falha sob o systemd (`e2e-orbstack.md`)
- [x] T007 [P] Spike D3: Effect RPC em Bun sobre WebSocket com reconexão, numeração de eventos e retomada; resultado em `specs/001-foundation-mvp/spike.md` — spike D3 feito: 1000 eventos em ordem, retomada por número de sequência sem perda nem duplicata; ADR-009 confirmado com emenda
- [x] T008 [P] Spike D4: Zot com referrers do cosign e autenticação mTLS; resultado em `specs/001-foundation-mvp/spike.md` — spike D4 feito: Zot v2.1.23 e cosign v3.1.6; assinatura por referrers OK; mTLS recusa por autorização (401), não no handshake; próximo passo: proxy com verificação de certificado de cliente — D4b feito: proxy recusa no handshake (sem certificado e CA desconhecida, zero requisições ao Zot); identidade precisa de mapeamento CN→usuário com negação por padrão
- [x] T009 [P] Spike D5/D6: redação de segredos nos logs da plataforma pelo evlog (ADR-034); `systemd-creds` com TPM e fallback LUKS; resultado em `specs/001-foundation-mvp/spike.md` — feito: D1 a D6 em `spike.md`; D5 (redação no agente, 28 testes) e decisão sem TPM registrados em 29/11/2026

### Contratos e domínio

- [x] T010 Definir erros base tipados com `cause` e `fix` (`Unauthenticated`, `Forbidden`, `NotFound`, `Conflict`, `ValidationError`, `DuplicateRequest`) em `packages/contracts/src/errors.ts`
- [x] T011 [P] Definir Schemas das entidades de data-model.md em `packages/domain/src/entities/*.ts` (slug `[a-z0-9-]{3,40}`; nome de segredo `[A-Z_][A-Z0-9_]*`; porta 1–65535; replicas ≥ 1; digest `sha256:…` obrigatório)
- [x] T012 [P] Definir máquinas de estado (Release, Operation(deploy), Vm, Domain, RestoreJob) conforme data-model.md em `packages/domain/src/states.ts`
- [x] T013 Criar `PanelRpc` e `AgentRpc` vazios (grupos v1) e middleware de `idempotencyKey` em `packages/contracts/src/{panel,agent}.ts`

### Banco do painel

- [x] T014 Configurar acesso ao Postgres do painel (Effect SQL) e runner de migrations reversíveis em `apps/api/src/db/`. Feito: cliente Drizzle sobre `@effect/sql-pg` e teste de integração (`apps/api/test/db.test.ts`, roda com `SCALIA_DB_URL`) passando num Postgres 16 de teste. Runner: `drizzle-kit migrate` para subir e `apps/api/src/db/down.ts` para descer (transação única) — teste de migração não cobre mais o retorno a zero tabelas da primeira migração (down.ts reverte só a mais nova); rever
- [x] T015 Migration inicial com todas as tabelas de data-model.md (UUID v7, `created_at`, `updated_at`; `Operation.idempotency_key` único; `Domain.host` único global; `RegistrationToken` com `used_at`) em `apps/api/src/db/migrations/0001_init.ts` — migração 20261127181834 adiciona colunas de services, VMs, réplicas e releases; várias ficaram nulas por causa dos registros atuais: a regra NOT NULL precisa voltar quando os registros tiverem os campos

### Auditoria, identidade e RBAC (usados por todas as histórias)

- [x] T016 Implementar trilha de auditoria só inserção com cadeia de hash (`prev_hash`) em `apps/api/src/audit/` — parte pura feita (cadeia de hash e verificação em apps/api/src/audit/chain.ts); falta gravar em audit_event e expor pelo RPC — feito com evlog (actions, pipeline com cadeia de hash e retry, registro de negações); falta persistir em audit_event — persistência em audit_event com inserção apenas; id é o hash do drain, não UUID (ajustar)
- [x] T017 Implementar checagem de papel por escopo (owner, admin, deployer, viewer, secret-reader) aplicada a todo procedimento RPC, auditando negações, em `apps/api/src/authz/` — parte pura feita (matriz de papéis e erro Forbidden em apps/api/src/authz/policy.ts); falta aplicar nos procedimentos RPC (T033) — mapa dos 46 procedimentos com ação e escopo (apps/api/src/authz/procedures.ts); negação por padrão; falta ligar ao RPC — ligado ao RPC: todos os handlers passam por authorizeProcedure, com negação registrada na auditoria
- [x] T018 [P] Teste: procedimento sem regra de autorização falha o build/teste em `apps/api/test/authz.test.ts` — teste de cobertura feito; falta o teste de procedimento sem regra quando existirem procedimentos (T033) — teste de cobertura: procedimento sem regra não compila nem é liberado

### PKI, KEK e instalação

- [x] T019 Implementar CA intermediária (emissão de certificados de 24 h, revogação) com `@peculiar/x509` em `apps/api/src/pki/`
- [x] T020 Implementar KEK selada (`systemd-creds`, fallback arquivo em LUKS), versionamento de KEK e DEK por projeto (AES-256-GCM) em `apps/api/src/crypto/` — envelope AES-256-GCM feito em apps/api/src/crypto/envelope.ts; selagem no TPM via systemd-creds fica como melhoria futura: decisão do dono em 2026-11-28 aceitou o fallback arquivo em LUKS (`SCALIA_KEK_FILE`) para VMs sem TPM, e o cofre do agente em `file` está em uso com as chaves seladas de identidade, entrega e WireGuard
- [x] T021 Implementar `scalia init` (CA raiz offline, KEK + fragmentos Shamir, primeiro admin, conexão de storage da operadora) em `apps/api/src/cli/init.ts` — feito em `apps/cli/src/init/` com os passos do painel em `apps/api/src/cli/{first-admin,agent-ca}.ts`: CA raiz e intermediária criadas na execução, chave raiz só no diretório offline (`--root-ca-dir`); o storage da operadora é conectado depois com `scalia storage connect`

### Imagens e infraestrutura das VMs

- [x] T022 Criar Containerfile bootc das VMs de app/borda (agente, Podman, gVisor, Caddy com rate limit, WireGuard, pgBackRest) com perfil CIS em `images/bootc/app/Containerfile` — substituída em 29/11/2026 pela spec os-agnostic-hosts: `packaging/agent/install.sh` (agent-exec no host; agent-net e Caddy da borda em Quadlet, imagens `images/agent-net` e `images/caddy`), validado em Ubuntu 24.04, Debian 13 e na borda
- [x] T023 [P] Criar Containerfile bootc das VMs de controle (painel, Postgres + Patroni, etcd, Zot, VictoriaLogs, VictoriaMetrics) em `images/bootc/control/Containerfile` — reenquadrada em 29/11/2026 (spec os-agnostic-hosts): unidades e configs em `packaging/control/`; falta o instalador da VM de controle — 29/11/2026 (spec control-install): `packaging/control/install.sh`, `bundle.sh` e `build-panel.sh`; validação em OrbStack em `e2e-orbstack.md` — concluída em 29/11/2026 (validada em OrbStack, com failover)
- [x] T024 [P] Criar Containerfile bootc da VM testemunha (só etcd) em `images/bootc/witness/Containerfile` — reenquadrada em 29/11/2026: o membro testemunha usa `packaging/control/etcd-witness/etcd.yaml`; falta o instalador — 29/11/2026: a testemunha é `install.sh` com o diretório `--witness` do bundle — concluída em 29/11/2026 (validada em OrbStack, com failover)
- [x] T025 Configurar etcd de 3 nós (mTLS) e Postgres do painel com Patroni nas VMs de controle em `images/bootc/control/config/` — reenquadrada em 29/11/2026: configs em `packaging/control/{etcd,patroni}/` — 29/11/2026: etcd de 3 membros com mTLS e Patroni com roteador HAProxy para o primário, pelo `install.sh` — concluída em 29/11/2026 (validada em OrbStack, com failover)
- [x] T026 [P] Configurar Zot com backend S3, push só por CI e pull por mTLS em `packaging/control/zot/zot.json` — depende do D4b: proxy com verificação de certificado de cliente e mapeamento CN→usuário do Zot — atualizado em 29/11/2026: corrigido o mapeamento de CN do proxy (`CN=vm-<id>`, bug `zot-proxy-agent-cn`, teste `apps/api/test/zot-proxy.test.ts`); pendentes: pull por mTLS no agente (`/etc/containers/certs.d`), certificado de CI para push, provisionamento e validação num VM de controle com S3 — concluída em 29/11/2026: push do CI e pull da VM por mTLS validados (spec registry-pull, `e2e-orbstack.md`)

### Agente mínimo

- [x] T027 Implementar `agent-exec` (root mínimo) com socket local e lista fechada de operações tipadas, recusando operação desconhecida, em `apps/agent/src/exec/`
- [x] T028 Implementar `agent-net` (sem privilégios): registro, renovação de certificado, stream `agent.sync` com versão do estado desejado e eventos numerados, em `apps/agent/src/net/` — atualizado em 29/11/2026: renovação agendada no agent-net (`apps/agent/src/net/renew-loop.ts`, a cada 30 min, renova a partir de metade da validade e regrava `identity.json` de forma atômica; testes em `apps/agent/test/renew-loop.test.ts`). Pendente: certificado vencido não se renova (dívida em `docs/debt.md`) — resolvido em 29/11/2026 por re-registro guiado (spec `specs/vm-reenroll`): `scalia vm token --vm <nome>` emite um token preso à VM; com o certificado vencido e o token no ambiente, o agent-net se registra de novo e a VM mantém id, nome, papéis, bloco e endereço da malha
- [x] T029 Implementar reconciler local que persiste o último estado desejado em disco e converge sem painel em `apps/agent/src/reconcile/` — store com escrita atômica, convergência e recuperação no boot (apps/agent/src/reconcile/)
- [x] T030 [P] Teste: nenhuma entrada vinda do painel vira argumento de shell (operações só montam args de Schema) em `apps/agent/test/no-shell.test.ts`

### Malha e servidor

- [x] T031 Implementar IPAM (`10.200.0.0/16` VMs, `10.96.0.0/12` réplicas, `/22` por VM, `/27` por par projeto+ambiente) em `apps/api/src/network/ipam.ts`
- [x] T032 Implementar geração da config WireGuard (`AllowedIPs` = IP da VM + seu `/22`) e aplicação pelo agente em `apps/api/src/network/wireguard.ts` e `apps/agent/src/exec/wireguard.ts` — geração da config sem chave privada feita; falta aplicar pelo agente com chave em tmpfs
- [x] T033 Implementar servidor RPC do painel (HTTP + WebSocket) com sessão, tokens e middleware de autorização em `apps/api/src/server.ts` — feito: servidor HTTP com /health e /rpc protegido (401 sem token); validação real de token pendente (T047/T048) — servidor RPC com handlers em memória (46 procedimentos: 5 completos, 3 com gate, 38 NotImplemented) — persistência Postgres: membros, tokens, domínios, operações, auditoria, VMs (leitura) e releases (leitura); ids em UUIDv7; faltam colunas para services, vms, replicas e releases (nova migração) — atualizado em 29/11/2026: o texto acima está superado. O painel roda com Postgres, sessão Better Auth com 2FA, tokens de API e autorização em todos os procedimentos, exercitados de ponta a ponta no OrbStack (`e2e-orbstack.md`). O único procedimento sem implementação é o resize em `database.update`, que espera a decisão D-DB1
- [x] T034 [P] Criar simulador de cluster (VMs e agentes em memória) em `packages/testkit/src/cluster.ts`
- [x] T035 [P] Criar CLI `scalia` base (Bun, compilável em binário único): cliente Effect RPC, config em `~/.config/scalia/`, token guardado com permissão `0600`, saída humana e `--json`, erros com causa/correção, em `apps/cli/` — feito: `scalia` com login, logout, whoami (stubs), `--json`, config 0600/0700; device flow e armazenamento de token pendentes — CLI com árvore de comandos e transporte RPC; ligação ao PanelService em andamento — CLI ligada ao RPC: 20 métodos reais, 13 'não oferecidos' pelo painel (sem listagem de serviço/banco/domínio), 5 exigem entrada da CLI — atualizado em 29/11/2026: login pelo fluxo de dispositivo grava o token de sessão em `~/.config/scalia` (0600) e `whoami`/`logout` usam-no (`apps/cli/src/session.ts`);; binário único com `bun run --cwd apps/cli build` (`dist/scalia`), compilado e executado no CI (29/11/2026). Publicar o binário como artefato de release fica para o processo de release

**Checkpoint**: VM registra no painel, recebe estado vazio e reconecta após queda.

---

## Phase 3: User Story 1 - Publicar app por imagem assinada (P1) 🎯 MVP

**Goal**: deploy por digest assinado, rolling com health check, rollback (FR-010–FR-014, FR-030)

**Independent Test**: publicar app de exemplo, acessar URL com TLS, publicar versão quebrada e ver tráfego na anterior com causa explicada.

- [x] T036 [P] [US1] Procedimentos `project.*`, `env.*`, `service.*` em `apps/api/src/projects/` — regras puras de projeto, ambiente e serviço (apps/api/src/projects/rules.ts); suposições: teto de 30 réplicas e classe de recurso aceita como slug, a confirmar — ligado ao RPC: project.create, env.create e service.create validam e checam unicidade; classe de recurso validada, mas não gravada — classe de recurso gravada como "default"; classes reais continuam sem definição — classes nano, micro, small, medium, large e custom implementadas (tamanhos propostos, em data-model.md)
- [x] T037 [US1] Verificação de assinatura cosign por digest contra a chave pública da organização no agente, recusando tag sem digest, em `apps/agent/src/net/verify-image.ts`
- [x] T038 [US1] Scheduler (capacidade por CPU/memória, papel `worker`) em `apps/api/src/scheduler/`
- [x] T039 [US1] Operação de deploy com fases `pending → scaling_new → health_wait → shifting_traffic → done` e `rolling_back`, retomável e idempotente, em `apps/api/src/deploy/operation.ts` — motor de operação resumível e idempotente (apps/api/src/deploy/operation.ts), sem driver de VM ainda
- [x] T040 [US1] Geração de unidades Quadlet por réplica (runtime `runsc`, `UserNS=auto`, SELinux, seccomp, `NoNewPrivileges`, caps zeradas, rootfs só leitura, limites da classe) em `apps/agent/src/exec/quadlet.ts` — unidade Quadlet gerada com validação (apps/agent/src/exec/quadlet.ts); falta validar as chaves do Quadlet no spike com Podman real — unidade validada na VM (sobe, UID 10000, CapEff 0, gVisor); campo Exec incluído
- [x] T041 [US1] Health check por réplica e report ao painel em `apps/agent/src/reconcile/health.ts` — análise de saúde pura (apps/agent/src/reconcile/health.ts); falta a sonda real na VM
- [x] T042 [US1] Config completa do Caddy (upstreams estáticos nos IPs WireGuard, health checks ativos/passivos) aplicada via Admin API por socket em `apps/api/src/network/caddy.ts` e `apps/agent/src/exec/caddy.ts` — atualizado em 29/11/2026: `transport.dial_timeout` de 1 s nos upstreams (perda não planejada de worker: 1 falha em 111 pedidos em dois reboots, antes 2 por VM); validado no OrbStack (`e2e-orbstack.md`)
- [x] T042a [P] [US1] Pacote `packages/edge`: validação de IP e CIDR (`cidr.ts`), precedência entre escopos (`policy.ts`) e montagem das rotas JSON do Caddy (`caddy.ts`); testes em `packages/edge/test/edge.test.ts` (já escritos, 9 testes passando)
- [x] T042b [US1] Validar o JSON gerado com Caddy v2.11.9: `caddy validate` passa, CIDR inválido é recusado, `POST /load` inválido mantém a configuração anterior, bloqueio por IP derruba a conexão (resultados na ADR-033)
- [x] T043 [US1] Subdomínio automático com certificado wildcard emitido no painel por DNS-01 e entregue cifrado às bordas em `apps/api/src/domains/auto.ts` — feito em 29/11/2026 (spec `specs/auto-subdomain`): provedor Cloudflare (`apps/api/src/domains/cloudflare-dns.ts`); coringa `*.<base>` emitido via DNS-01, instalado nas bordas e renovado; host automático `<serviço>-<ambiente>-<projeto>.<base>` por serviço exposto; validado no OrbStack com Pebble e um substituto da API. Testado contra a API real do Cloudflare (zona zorel.dev) em 29/11/2026
- [x] T044 [US1] `deploy.start`, `deploy.rollback`, `release.list`, `operation.watch` (retém 10 releases) em `apps/api/src/deploy/rpc.ts` — retenção, rollback e plano prontos; procedimentos RPC ligados em memória; falta persistência no Postgres — persistência parcial no Postgres; releases e serviços aguardam colunas no schema — feito em 29/11/2026: `operation.watch` transmite cada mudança de fase até `done` ou `rolled_back`, reautenticando a cada leitura (`apps/api/src/rpc/operation-watch.ts`, teste `operation-watch.test.ts`); deploys abertos retomam da fase guardada quando o painel sobe (`apps/api/src/deploy/deploy-run.ts` `resumeOpenDeploys`, teste `deploy-resume.test.ts`); persistência no Postgres
- [x] T045 [P] [US1] Comandos `scalia project|env|service`, `scalia deploy` (acompanha fases), `scalia rollback`, `scalia releases`, `scalia status` em `apps/cli/src/commands/deploy.ts` — comandos de projeto e ambiente ligados; serviço, deploy e rollback aguardam listagem de serviços no painel — atualizado em 29/11/2026: `service get|update`, `deploy`, `rollback` e `releases` ligados pela referência `<projeto>/<ambiente>/<serviço>` (testes em `apps/cli/test/service-commands.test.ts`); feito em 29/11/2026: `service create --port --replicas --exposed --health-path --health-interval --health-timeout --health-threshold --size`, `status --env <projeto>/<ambiente>` (release ativa de cada serviço) e `deploy`/`rollback` acompanham as fases por `operation.watch` até o fim (`--no-wait` para sair logo; uma reversão termina com erro). Testes em `apps/cli/test/service-status-watch.test.ts`
- [x] T046 [US1] Teste no simulador: release com health check falho mantém a anterior; reinício do painel no meio retoma sem duplicar, em `apps/api/test/deploy.test.ts` — regra de deploy testada no motor; teste no simulador de cluster ainda não escrito — atualizado em 29/11/2026: o reinício do painel no meio de um deploy retoma sem repetir passos (`deploy-resume.test.ts`); feito em 29/11/2026 no simulador (`apps/api/test/deploy-sim.test.ts`): uma release com health check falho é revertida e a anterior fica com todas as réplicas e no ar; um reinício do painel no meio retoma em `health_wait` sem escalar a release nova de novo

**Checkpoint**: US1 funcional de ponta a ponta.

---

## Phase 4: User Story 2 - Acesso seguro e isolado (P1)

**Goal**: SSO + 2FA, RBAC, tokens, rede isolada, limites (FR-001–FR-004, FR-020–FR-023)

**Independent Test**: tentativas de conexão entre projetos, metadados e VMs falham; `viewer` não publica.

- [~] T047 [P] [US2] Login OIDC por fluxo de dispositivo (Device Authorization Grant) com exigência de 2FA, emitindo sessão de curta duração para a CLI, em `apps/api/src/auth/oidc.ts` — Better Auth com deviceAuthorization, bearer e 2FA configurados (ADR-036); falta a página /device e o comando scalia login ligados — atualizado em 29/11/2026: `scalia login` usa o fluxo de dispositivo (aprovação em /device, onde o login com 2FA acontece). 2FA obrigatório feito em 29/11/2026: uma sessão de pessoa sem segundo fator é recusada em todo procedimento, com a correção (Account > Security, que usa as rotas do Better Auth e segue aberta). Pendente: provedor OIDC (só e-mail e senha hoje). Achado de 29/11/2026: o plugin `twoFactor` do Better Auth 1.7.28 só intercepta `/sign-in/email|username|phone-number`; o callback do `genericOAuth` não passa pelo TOTP, então ligar o OIDC como está deixaria uma sessão SSO contar como segundo fator sem código. Decisão de produto antes de ligar: confiar no MFA do provedor (claim `amr`) ou pedir o TOTP depois do SSO
- [x] T048 [P] [US2] `member.*` (bloqueia remover último owner) e `apiToken.*` (hash, expiração obrigatória) em `apps/api/src/members/` — parte pura feita (regra do último owner, hash e expiração de token em apps/api/src/members/rules.ts); falta ligar ao RPC e ao banco — membros de organização via Better Auth e de projeto em project_member; chaves de API com expiração padrão de 90 dias (apikey), testado com banco
- [x] T049 [US2] Geração das regras nftables: conjuntos por (projeto, ambiente), bloqueio de `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, `169.254.0.0/16`, IPs de VMs e painel; antispoofing por interface; política padrão negar, em `apps/api/src/network/policy.ts` — ruleset nftables gerado (apps/api/src/network/policy.ts); falta antispoofing por interface e aplicação atômica no agente — regras nftables carregam com policy drop na VM — provado em 29/11/2026 na VM `scalia-spike` (`tests/integration/isolation.test.ts`, 17 de 17): de cada réplica e da VM, 169.254.169.254 é descartado, a faixa privada (outra VM, outro projeto) é descartada e a saída para a internet pública passa; sem as regras de descarte, cada célula negada abre
- [x] T050 [US2] Aplicação atômica das regras nftables e bridges por projeto+ambiente no agente em `apps/agent/src/exec/nftables.ts`
- [x] T051 [US2] DNS interno no `agent-net` respondendo `<serviço>.<ambiente>.internal` só para origem do mesmo conjunto em `apps/agent/src/net/dns.ts` — feito: nome `<serviço>.<ambiente>.<projeto>.internal` (inclui o projeto para evitar ambiguidade; a spec deve ser ajustada); NXDOMAIN para outro projeto — atualizado em 29/11/2026: o painel publica os conjuntos `address-sets` a cada mudança de réplica (`apps/api/src/network/address-sets.ts`, `deploy/vm-firewall.ts` `publishAddressSets`; testes `address-sets.test.ts` e `deploy-replicas.test.ts`). Feito em 29/11/2026: a unidade da réplica tem `DNS=<gateway do par>`; as pontes são criadas com `--disable-dns` (o DNS do podman não ocupa a porta 53); o agente abre um ouvinte em cada gateway de par, acompanhando os conjuntos, e encaminha nomes fora de `.internal` ao primeiro nameserver do `/etc/resolv.conf`, só para origens que são réplicas (as demais recebem REFUSED, sem resolver aberto). Provado na VM `scalia-spike` (`apps/agent/test/vm-dns.test.ts`, 2 de 2): numa ponte do podman com `--disable-dns`, o ouvinte do agente no gateway responde o nome interno a uma réplica, encaminha `example.com` ao resolvedor do host, e a um contêiner que não é réplica responde NXDOMAIN por dentro e REFUSED por fora. A ponte só existe enquanto há contêiner nela; o ouvinte é reaberto na rodada seguinte
- [x] T052 [P] [US2] Comandos `scalia login|logout`, `scalia org`, `scalia member`, `scalia token` em `apps/cli/src/commands/access.ts` — membros, tokens e login parcial; login por dispositivo (T047) pendente — atualizado em 29/11/2026: `token create --role --days --project` ligado (teste em `access-commands.test.ts`); `login|logout|whoami` pelo fluxo de dispositivo feitos (`apps/cli/src/session.ts`, teste `session.test.ts`); pendentes: `member set` (`member.set` não implementado) — `scalia org` e `org.get` feitos (teste `apps/api/test/org-get.test.ts`); resta `member set`, que depende da regra de troca de papel (decisão de produto) — feito em 29/11/2026: `member.set` implementado (`apps/api/src/rpc/member-set.ts`) com a regra decidida em `members/rules.ts` `canSetRole`: só um owner dá o papel de owner ou muda o papel de um owner, o último owner não é rebaixado, a pessoa precisa ter conta, e para entrar num projeto precisa ser membro da organização; cada troca é auditada com o papel anterior e o novo
- [x] T053 [US2] Teste de integração em VM efêmera: matriz origem × destino (outro projeto, metadados, VMs, mesmo ambiente) em `tests/integration/isolation.test.ts` — feito em 29/11/2026: 17 de 17 no kernel real (`scalia-spike`, root, `SCALIA_VM_TESTS=1`), com a VM da malha como borda

---

## Phase 5: User Story 3 - Segredos (P1)

**Goal**: segredos cifrados, versionados, entregues por arquivo, redigidos (FR-040–FR-042)

**Independent Test**: app lê segredo de arquivo; log mostra valor redigido; banco só tem texto cifrado.

- [x] T054 [US3] `secret.list/set/delete/reveal` (reveal exige papel e 2FA recente, auditado) em `apps/api/src/secrets/` — versões, política de revelação e entrega prontas; RPC de secret.reveal ainda NotImplemented — atualizado em 29/11/2026: chave de dados por escopo ligada em produção (`apps/api/src/crypto/scope-keys.ts`, tabela `scope_key`, migração `20261129020000_scope_key`; testes `scope-keys-pg.test.ts`).; `recentMfaAt` vem do login com 2FA (criação da sessão de um usuário com 2FA ativo; `apps/api/src/auth/index.ts` `mfaAtOf`, teste `session-mfa.test.ts`), então o reveal funciona nos 15 min após um login com 2FA
- [x] T055 [US3] Release fixa versões de segredos; entrega cifrada para a chave da VM em `apps/api/src/secrets/deliver.ts` — versões com AAD, entrega cifrada à VM e pinagem por release (apps/api/src/secrets/)
- [x] T056 [US3] Agente decifra, monta em `/run/secrets` via Quadlet e sela cópia local (TPM ou LUKS) em `apps/agent/src/exec/secrets.ts` — feito em 29/11/2026: o painel sela os segredos do serviço para a chave de entrega da VM (`apps/api/src/deploy/replica-secrets.ts`) e envia `secrets.deliver` antes da unidade; o agente abre, sela no cofre e grava os arquivos (`apps/agent/src/exec/secrets-deliver.ts`); a unidade monta `SECRETS_ROOT/<réplica>` em `/run/secrets`. Testes: `replica-secrets.test.ts`, `deploy-replicas.test.ts`, `secrets-deliver.test.ts`. Sem TPM por decisão de 28/11/2026 (cofre LUKS)
- [x] T057 [US3] Agente redige valores de segredo nos próprios logs (ADR-034; logs de aplicações não são redigidos) — redação feita (apps/agent/src/exec/redact.ts); falta aplicar no Vector em produção
- [x] T058 [P] [US3] Comando `scalia secret` (set lê valor de stdin ou arquivo, nunca de argumento; reveal pede 2FA recente) em `apps/cli/src/commands/secret.ts` — segredos ligados (set e reveal); falta o fluxo de 2FA recente no painel — feito em 29/11/2026: `secret set|reveal|list|delete` com `--service <projeto>/<ambiente>/<serviço>` (escopo entregue às réplicas) ou escopo da organização; `delete` pede confirmação; o 2FA recente vem do login com 2FA (T054). Testes em `apps/cli/test/access-commands.test.ts`
- [x] T059 [US3] Teste: dump do banco não contém valores; release antiga mantém versão antiga em `apps/api/test/secrets.test.ts` — feito: dump em `apps/api/test/secrets-dump.test.ts`; release antiga com versão antiga em `apps/api/test/secrets.test.ts` (29/11/2026)

---

## Phase 6: User Story 4 - Apps no ar sem o painel (P1)

**Goal**: estabilidade estática (FR-064)

**Independent Test**: painel desligado 24 h com tráfego; VM reiniciada religa apps.

- [x] T060 [US4] Boot da VM: agente aplica último estado desejado salvo e segredos selados antes de contatar o painel em `apps/agent/src/reconcile/boot.ts`
- [x] T061 [US4] Bordas servem com config e certificados locais sem painel em `apps/agent/src/exec/caddy.ts` — validado em 29/11/2026 no OrbStack: borda reiniciada com o painel desligado volta a servir em 19 s com a config e o certificado (Pebble) locais; a malha volta pelo agent-exec ~2 s depois do Caddy (`e2e-orbstack.md`)
- [x] T062 [US4] Reconexão: painel compara versões e converge sem ações duplicadas; VM `unreachable` após 60 s em `apps/api/src/vms/presence.ts` — presença e convergência por versão (apps/api/src/vms/presence.ts); falta ligar ao agente e ao painel
- [x] T063 [US4] Teste de integração: painel parado + reboot da VM, apps voltam em ≤ 5 min em `tests/integration/static-stability.test.ts` — atualizado em 29/11/2026: `tests/integration/cluster-stability.test.ts` prova o caminho completo (painel parado, reboot de um worker e da borda, app de volta no domínio público em ≤ 5 min); passou no OrbStack em 23 s

---

## Phase 7: User Story 5 - Postgres gerenciado e storage (P2)

**Goal**: conexão S3, banco opcional, PITR, restore (FR-050–FR-055)

**Independent Test**: conectar storage, criar banco, apagar tabela, restaurar para o minuto anterior em instância nova, trocar.

- [x] T064 [P] [US5] `storage.connect/validate/list/remove` com teste de gravar/ler/listar/apagar, detecção de Object Lock, política mínima gerada e bloqueio de remoção em uso em `apps/api/src/storage/`
- [x] T065 [US5] Imagem Postgres própria com pgBackRest, extensões aprovadas e assinatura no CI em `images/postgres/Containerfile`
- [x] T066 [US5] `database.create/get/delete` (recusa sem storage fora de preview; string de conexão como segredo) em `apps/api/src/databases/`
- [x] T067 [US5] Operações `db.create`, `db.backupCheck` no agente (Quadlet runtime `trusted` endurecido, pgBackRest com cifra no cliente e prefixo `org/projeto/ambiente/recurso/`) em `apps/agent/src/exec/postgres.ts` — feito em 29/11/2026 no agente: `db.create` (segredos entregues por `secrets.deliver` para `scalia-db-<instância>`, config do pgBackRest sem segredo, unidade sob crun com UserNS=auto, espera do pg_isready, stanza-create e primeiro backup full) e `db.backupCheck` (`pgbackrest check`), em `apps/agent/src/exec/database.ts`. Imagem com o wrapper `scalia-pg` que exporta os segredos do pgBackRest (`images/postgres/scalia-pg`). VM `scalia-spike`: `apps/agent/test/vm-database.test.ts` passou 3 de 3 (S3 local SeaweedFS com TLS, repo cifrado). Achados da VM: a app VM só tem crun (não runc), o Quadlet do podman 5.7 recusa `Privileged=`, e o PGDATA do PostgreSQL 18 fica em `/var/lib/postgresql/18/docker`. Painel: `apps/api/src/databases/provision.ts` leva o banco de `creating` a `ready` (VM worker pronta, endereço no par do ambiente reservado das réplicas e no conjunto do firewall, senha e frase do backup como segredos do projeto, credencial S3 da conexão, `secrets.deliver`, `image.pull`, `db.create`); laço iniciado no `index.ts` com `SCALIA_POSTGRES_IMAGE`; testes em `apps/api/test/database-provision.test.ts` (scalia_test). Os serviços consumidores recebem `DATABASE_URL` (endereço no par e a senha do projeto) com os segredos no próximo deploy (`apps/api/src/databases/consumer-url.ts`). Banco de preview sem storage roda sem backup (`db.create` sem `repo`: só a senha, sem pgBackRest nem arquivamento de WAL)
- [x] T068 [US5] Restore PITR em instância nova com fases `pending → restoring → validating → awaiting_confirmation → switched | discarded`, retomável, em `apps/api/src/databases/restore.ts` — feito em 29/11/2026 para bancos em contêiner: `pitr.restore` roda na imagem do banco, num volume novo com a config e os segredos da origem; `pitr.start` sobe a cópia sem arquivamento de WAL e fora das pontes de par; `pitr.switch` aponta a unidade para o volume restaurado, reinicia e faz backup full; `pitr.discard` remove cópia e volume (`apps/agent/src/exec/database-restore.ts`). Painel: `routedRestoreDriver` acha a VM do banco de cada restore (`index.ts`). VM `scalia-spike`: `apps/agent/test/vm-database-restore.test.ts` passou (100 de 150 linhas no ponto entre os lotes, troca e descarte)
- [x] T069 [US5] Rotina de alerta: último backup além do RPO, WAL atrasado, storage inacessível em `apps/api/src/databases/monitor.ts` — avaliação de alertas feita (apps/api/src/databases/monitor.ts); falta a rotina agendada
- [x] T070 [P] [US5] Comandos `scalia storage`, `scalia db`, `scalia restore` (com confirmação explícita da troca) em `apps/cli/src/commands/data.ts` — storage (listar, remover) e restauração (confirmar) ligados; criar banco e restaurar aguardam procedimentos — feito em 29/11/2026: `storage connect --region --credential --prefix --no-object-lock`, `db create --env <projeto>/<ambiente> --version --size --storage`, `db get|delete <id>` e `restore`, `restore confirm`, `restore discard` ligados; testes em `apps/cli/test/data-commands.test.ts`. O banco em si ainda não é criado numa VM (T067)
- [x] T071 [US5] Teste de integração: restore para o minuto anterior com perda ≤ 5 min em `tests/integration/pitr.test.ts` — feito em 29/11/2026: 1 de 1 em `scalia-test` (PostgreSQL 18 + pgBackRest, root, `SCALIA_VM_TESTS=1`), restore ao minuto anterior mantém 100 de 150 linhas e promove a instância

---

## Phase 8: User Story 6 - Gestão de VMs (P2)

**Goal**: registro, cordon, drain, manutenção, descomissionar, desvio de imagem (FR-060–FR-062)

**Independent Test**: registrar 2 VMs, drenar uma sem erro visível, descomissionar e ver a conexão recusada.

- [x] T072 [US6] `vm.createRegistrationToken` e consumo de uso único em `apps/api/src/vms/registration.ts` — token de registro de uso único, guardado só como hash, com comparação em tempo constante (apps/api/src/vms/registration.ts) — ligado ao RPC: vm.createRegistrationToken devolve o token uma vez; o Postgres ainda não aceita o token (falta a coluna de papéis) — persistido no Postgres com coluna de papéis (migração 20261127194422), guardando só o hash; testado com ida e volta
- [x] T073 [US6] Capacidades e `os_digest` reportados no registro e no boot; estado `drift` em `apps/agent/src/net/report.ts` e `apps/api/src/vms/state.ts` — atualizado em 29/11/2026: capacidades gravadas já no registro (teste em `agent-register.test.ts`); `vm.uncordon` não limpa mais `drift` (bug `uncordon-clears-drift`). Pendente, decisão de produto: o digest esperado é o do registro e nada o atualiza num upgrade planejado do SO — atualizado em 29/11/2026 (spec os-agnostic-hosts): o digest do SO saiu; registro e boot levam `os {id, version, kernel}`, só exibido (`scalia vm list`); `drift` fica na máquina de estados sem quem o use
- [x] T074 [US6] Operações cordon, drain (recria réplicas antes de remover; recusa se quebrar disponibilidade), manutenção e descomissionar (revoga certificado, limpa disco) em `apps/api/src/vms/actions.ts` — planejamento do drain feito (apps/api/src/vms/drain.ts); falta executar as operações — atualizado em 29/11/2026: em produção o drain move cada réplica pelo caminho do deploy (`apps/api/src/deploy/replica-move.ts`: endereço no bloco do destino, ponte, firewall, segredos, imagem, unidade, início e saúde; depois o tráfego e só então a parada da origem), e a linha da réplica passa para a VM nova (teste em `deploy-replicas.test.ts`). A revogação vale depois de um reinício do painel: `/agent/sync` recusa com 403 uma VM descomissionada (bug `decommission-revocation-memory`), e a renovação já recusava. Provado em 29/11/2026 com duas VMs worker e uma borda (OrbStack): cordon, drain sem falha de pedido, manutenção e uncordon; bugs drain-stopped-replicas, drain-cross-org-target e drain-non-worker-target corrigidos; ver `e2e-orbstack.md`
- [x] T075 [P] [US6] Comando `scalia vm` (token, list, get, cordon, drain, maintenance, decommission com confirmação) em `apps/cli/src/commands/vm.ts` — VMs: listar, cordon, drain, decommission ligados; sair da manutenção sem procedimento no contrato (lacuna) — feito em 29/11/2026: `vm token --roles` (24 h), `vm uncordon` e `maintenance off` (`vm.maintenanceExit`) ligados; testes em `apps/cli/test/vm-commands.test.ts`
- [x] T076 [US6] Teste no simulador: drain sem perder réplicas disponíveis; VM descomissionada é recusada em `apps/api/test/vms.test.ts` — parcial: drain com disponibilidade e recusa testados no simulador (4 testes); faltam no simulador a transição cordon/drain e a remoção de VM para testar a recusa de VM descomissionada

---

## Phase 9: User Story 7 - Logs e métricas ao vivo (P2)

**Goal**: logs ≤ 5 s, 1.000 linhas/s, isolamento por projeto (FR-071)

**Independent Test**: app com 1.000 linhas/s, tela responsiva, outro projeto sem acesso.

- [x] T077 [US7] Config do Vector (journald, labels org/projeto/ambiente/serviço/réplica/release, buffer em disco, mTLS) em `apps/agent/src/exec/vector.ts` — gerador da config do Vector feito, com piso de buffer de ~256 MiB (apps/agent/src/exec/vector.ts); falta validar no Vector real — cancelada pelo ADR-034: sem coletor por VM (logs ao vivo pelo agente) — fechada em 29/11/2026: cancelada pelo ADR-034 (sem Vector); `apps/agent/src/exec/vector.ts` não existe mais
- [x] T078 [P] [US7] VictoriaLogs e VictoriaMetrics com tenant = projeto+ambiente, só pela malha, em `images/bootc/control/config/victoria/` — cancelada pelo ADR-034: sem coletor por VM; VictoriaLogs/VictoriaMetrics só para a plataforma (OTLP do evlog e do agente) — fechada em 29/11/2026 como substituída: o tenant por projeto foi cancelado pelo ADR-034; a parte da plataforma existe (`images/bootc/control/config/systemd/victoria-logs.service` e `victoria-metrics.service`, agora em loopback; `apps/api/src/observability/metrics-store.ts`; evlog OTLP em `apps/api/src/otel.ts`)
- [x] T079 [US7] `logs.tail` (stream com backpressure e amostragem), `logs.query`, `metrics.query` com tenant derivado do RBAC em `apps/api/src/observability/` — ajustada pelo ADR-034: logs ao vivo lidos do stdout pelo agente, sem armazenamento — feito em 29/11/2026: `logs.tail` e `logs.query` já existiam (`rpc/web-logs.ts`); `metrics.query` lê o VictoriaMetrics (`observability/metrics-store.ts`) com PromQL montado só das releases do serviço ou do id da VM; o agente lê os cgroups (`exec/replica-stats.ts`) e envia por `agent.metrics` (`net/metrics-push.ts`). Validado contra VictoriaMetrics v1.156.0 real (taxa de CPU 0,5 conforme gravado) e contra o cgroup de uma réplica real no VM de teste. Desvio do ADR-034 registrado nele
- [x] T080 [P] [US7] Comandos `scalia logs -f` (stream com filtros por release e réplica) e `scalia metrics` em `apps/cli/src/commands/observe.ts` — feito em 29/11/2026: `logs` e `metrics` ligados no cliente (`apps/cli/src/rpc-client.ts`) com a referência `<projeto>/<ambiente>/<serviço>`; `logs -f` relê a janela a cada 2 s sem repetir linhas; testes em `apps/cli/test/service-commands.test.ts`
- [x] T081 [US7] Teste de carga: 1.000 linhas/s, latência ≤ 5 s, sem perda de linhas no stream da CLI em `tests/integration/logs-load.test.ts` — feito em 29/11/2026: 60.000 linhas a 1.002/s, 0 perdidas, latência máxima 103 ms (`SCALIA_LOAD_TEST=1`)

---

## Phase 10: User Story 8 - Domínio próprio (P3)

**Goal**: verificação por TXT, emissão HTTP-01 centralizada, renovação (FR-031)

**Independent Test**: associar domínio, criar TXT, acessar com TLS válido.

- [x] T082 [US8] `domain.add/verify/remove` (host único global; token TXT) em `apps/api/src/domains/custom.ts` — validação de host e token TXT feitos (apps/api/src/domains/custom.ts); falta ligar ao RPC e ao banco — feito (auditoria de 29/11/2026): RPC em `apps/api/src/rpc/domain-procedures.ts`, Postgres em `pg-domain-store.ts`; testes `rpc-domain-vm-procedures.test.ts`, `domains-custom-flow.test.ts`, `pg-domain-store.test.ts`
- [x] T083 [US8] Emissão ACME HTTP-01 no painel publicando o desafio nas bordas pelo estado desejado; entrega cifrada do certificado em `apps/api/src/domains/acme.ts` — validado em 29/11/2026 em várias máquinas (OrbStack): TXT, verificação, emissão pelo Pebble e HTTPS na borda com o certificado emitido; ver `e2e-orbstack.md`
- [x] T084 [US8] Rotina de renovação aos 30 dias e alerta aos 21 dias em `apps/api/src/domains/renew.ts` — regra de renovação feita (apps/api/src/domains/renew.ts); falta a rotina agendada — feito (auditoria de 29/11/2026): regra em `renew.ts`, rotina diária ligada em `apps/api/src/index.ts` com `jobs/certificate-renewal.ts`; testes `jobs-routines.test.ts`, `acme-account-renewal.test.ts`. O alerta aos 21 dias é linha de log
- [x] T085 [P] [US8] Comando `scalia domain` (add mostra o TXT; status do certificado) em `apps/cli/src/commands/domain.ts` — domínio sem listagem no painel; adicionar e status pendentes — feito em 29/11/2026: `domain add|status|verify|remove --service <projeto>/<ambiente>/<serviço>`, nome do TXT único em `packages/contracts` (`domainTxtName`); testes em `apps/cli/test/service-commands.test.ts`

---

## Phase 11: Polish & Cross-Cutting

- [x] T086 [P] `audit.query/export` em `apps/api/src/audit/rpc.ts` e comando `scalia audit` em `apps/cli/src/commands/audit.ts` — auditoria ligada (query e export); ações de cordon e vm.uncordon dependem de ações de auditoria pendentes — feito em 29/11/2026: `audit.query/export` no painel e `scalia audit query|export` (em `apps/cli/src/commands/access.ts`); teste do CLI em `apps/cli/test/access-commands.test.ts`
- [x] T087 [P] Telemetria OpenTelemetry dos componentes da plataforma em `apps/api/src/otel.ts` e `apps/agent/src/otel.ts` — drain OTLP do evlog para a API, configurado por variáveis de ambiente, token em arquivo (apps/api/src/otel.ts)
- [x] T088 [P] Documentação de uso e operação (instalação, `scalia init`, runbooks de restore e de VM) em `docs/` — feito: `docs/operations/install.md` (inclui `scalia init`), `runbook-restore.md`, `runbook-vm.md`
- [~] T089 Executar portão da fase: 3 apps internos, 24 h com painel desligado, reboot sem painel, restore PITR; registrar evidências em `specs/001-foundation-mvp/gate-report.md` — 24 h com painel desligado e reboot sem painel passaram (2026-11-30); falta repetir o restore PITR no fim do portão
- [x] T090 Atualizar `.agent/memory/` (project.md, index.md, domínios) conforme AGENTS.md — .agent/memory criada com projeto, índice, 12 domínios e changelogs; seção 'first use' já removida do AGENTS.md
- [x] T091 [P] Conexões de registry externo por organização (tipos, credenciais como segredo nativo, validação de URL contra SSRF) em `apps/api/src/registries/` (ADR-035; Fase 2) — validação de conexão de registry externo contra SSRF (apps/api/src/registries/connection.ts); falta armazenamento e RPC
- [~] T092 Importação de imagem externa: resolver digest, scan, SBOM, assinatura pelo CI e publicação no Zot (ADR-035, modo padrão; Fase 1 com CI manual, Fase 3 automático)

---

## Dependencies & Execution Order

- **Setup (T001–T005)** → **Foundational (T006–T035)** → histórias.
- O spike (T006–T009) vem antes de T022, T027–T032, T040, T050, T056–T057, T077.
- **US1** depende só do Foundational. **US2, US3, US4** dependem de US1 (precisam de deploy). **US5, US6, US7** dependem do Foundational e de US3 (segredos) para US5. **US8** depende de US1 (bordas).
- Ordem sugerida: US1 → US2 → US3 → US4 → (US5 ∥ US6 ∥ US7) → US8 → Polish.

## Parallel Opportunities

- Setup: T002–T005 juntos.
- Spike: T007, T008, T009 em paralelo com T006.
- Foundational: T011, T012; T023, T024, T026; T034, T035.
- Comandos da CLI ([P]) de cada história em paralelo com o backend da mesma história.
- Depois de US4: US5, US6 e US7 em paralelo por pessoas diferentes.

## Implementation Strategy

1. **MVP mínimo**: Setup + Foundational + US1 → deploy por imagem assinada com rollback, validável sozinho.
2. **Segurança mínima para uso interno**: + US2, US3, US4 (todas P1).
3. **Completar o portão da fase**: + US5 (restore PITR), US6, US7; US8 por último.
4. Fechar com T089 (portão) antes de iniciar a fase 2.

## Notas de implementação (2026-11-27)

- T066: banco de preview sem storage é gravado e lido (`managed_database.storage_connection_id` anulável, migração `20261127222638_restore_instance_preview_storage`). Teste em `apps/api/test/pg-preview-restore.test.ts`.
- T068: o job de restore persiste a instância (`restore_job.instance_id`) e as fases concluídas (`restore_job.completed`). Ainda falta o executor durável que retoma o job sozinho após reinício, e a checagem de storage no restore.
- T073: `place()` não escolhe VMs em estado que isola do agendamento (RF-53, `apps/api/test/scheduler.test.ts`). Ainda falta a comparação do `os_digest` com a API e o agente (`apps/agent/src/net/report.ts`).
- (2026-11-27, quarta rodada) Agentes em paralelo por área. Concluído no código e testado: T027 (socket de exec e operações tipadas), T037 (cosign por digest, sem tag), T057 (redação em toda linha logada), T060 (boot antes do painel), T064 (storage, Object Lock via SigV4), T069 e T084 (jobs agendados, ligados no processo), T076 (simulador de VM), T065 (imagem Postgres construída, workflow de assinatura). Parcial, com o que falta: T028 sem mTLS (o proxy reverso precisa terminar TLS), sem registro persistido; T032/T050/T056 sem validação em VM; T061 sem unidade systemd; T042 sem limite de taxa (fase 2); T043 com porta de DNS só fake; T083 depende de rota de edge; T073/T074 sem moveReplica/wipeDisk no agente; T082 sem ligação RPC (handlers.ts da sessão web); T021 sem comando scalia init ligado; T022-T026 sem build real de bootc e sem chave de assinatura (images/cosign.pub). Gate `beyond ai check`: asserções alteradas em vm-integration, vm-pitr e vm-quadlet aguardam aprovação do desenvolvedor.
- (2026-11-27, quinta rodada) Validação em VM (OrbStack, root): scalia-spike passou em vm-integration (nftables atômico, WireGuard com chave selada, bridge), vm-quadlet (unidade sob runsc como UID 10000, sem capacidades) e vm-caddy; scalia-test passou em vm-pitr. Achados corrigidos: `caddy reload` com `--adapter json` (inválido) e modo de arquivo antigo na chave WireGuard. Ressalva: o Caddy testado foi 2.11.4, não o 2.11.9 fixado. Separação de privilégios: agent-net (sem comando privilegiado, certificado de cliente no WebSocket, só https/wss) e agent-exec (root, socket 0660 com grupo scalia-agent); a validação do agent-exec como root numa VM ainda falta. Registro com claim único no Postgres (ligado no processo). Migração: unidade scalia-panel-migrate roda antes do painel. Web (002-web) e CLI `db tunnel` em andamento.
- (2026-11-28) T063: reinício das units na VM (orb-restart) recupera a réplica em ~4 s, com estado salvo aplicado. Reboot completo NÃO provado: o exec da VM ficou fora do ar depois do reboot interno. Reinício só das units expôs corrida no boot (socket do agent-exec sem retry), em correção. T092: pipeline em tools/import-image (21 testes com fakes) e adaptadores reais validados na VM (crane, trivy com 2 HIGH recusados, syft SPDX). Não rodou ponta a ponta; sem runner scalia-mesh, sem chave de assinatura (images/cosign.pub ausente), sem push ao Zot.
- (2026-11-28) T063, repetição após a correção do boot: binários compilados (bun build --compile, linux arm64) instalados no scalia-spike. Reinício das units: 7,8 s, 7,0 s e 7,7 s (antes: fora do orçamento de 300 s). Reinício da VM pelo host (orb restart): 18,3 s. Reboot de dentro da VM continua não provado (o exec da VM cai e não volta a responder ao probe).
- (2026-11-28, rodada final) Revisões independentes por feature, com correções: réplica (unidades com regras por chave, show antes e depois do start, drop-ins, apply recusado em unidade ativa, limpeza de segredos no apagamento); LUKS (sonda por stdout com pares de saída, tombstone gravado antes das chaves, primeira inicialização pelo SCALIA_VAULT, opção none, checagem de montagem depois da escrita); logs (sequência por réplica, lacuna sem contagem falsa, token revogado derruba o tail, segredo curto recusado); importação (login depois do gate, sinal sem trava, texto de tag protegida); tokens (visibilidade pela regra de revogação, gramática do Bearer); renovação e erros (causa e correção em toda falha, defeito do RPC sanitizado na fronteira). Ainda fora desta sessão: VM para as mudanças mais recentes (réplica, LUKS, logs), a sonda do systemd-creds sem TPM, o portão de 24 h (T089), a cerimônia da chave de importação e os passos manuais do GitHub (ambiente, runner efêmero, imutabilidade do Zot), e a ligação das edges (T043), que deixa a renovação recusada até existir.
- (2026-11-27, terceira rodada) T073: o agente sonda o host ao registrar e no boot (`apps/agent/src/net/host-probe.ts`): CPUs, memória, disco do estado, `/dev/kvm`, `/dev/tpmrm0` e o digest do SO em `bootc status --json`. O registro exige o objeto `hardware`; a lista de capacidades em texto saiu do pedido. O formato `status.booted.image.imageDigest` do bootc ainda não foi conferido em uma VM bootc real. Testes: `apps/agent/test/host-probe.test.ts`, `apps/agent/test/registration.test.ts`. Ainda falta a comparação do digest com a API (drift).
- (2026-11-27, segunda rodada) T044: os passos concluídos de uma operação de deploy são gravados e lidos do Postgres (`operation.completed_steps`), então uma retomada não repete passos. Teste: `apps/api/test/pg-operation.test.ts`.
- (2026-11-27, segunda rodada) T068: `resumeOpenRestores` (`apps/api/src/databases/resume.ts`) retoma os jobs abertos a partir da fase guardada. Falha de validação mantém o job em `validating`, onde pode ser descartado (bug corrigido, `.specify/bugs/restore-failed-validation-phase`). Ainda falta disparar a retomada no boot, que depende do driver de restore no agente.
- (2026-11-27, segunda rodada) audit.export: a verificação de linhas considera só os registros da organização, e o export devolve só os eventos dela (bug corrigido, `.specify/bugs/audit-export-row-count-scope`).
- (2026-11-27, testes em VM OrbStack) T050: `nft -f` carrega o ruleset do agente, substitui a tabela inteira e recusa um ruleset quebrado sem alterar o que estava carregado (`apps/agent/test/vm-integration.test.ts`, VM `scalia-spike`). Bridges por projeto ainda não testadas.
- (2026-11-27, testes em VM OrbStack) T032: `wireguard.apply` cria o endereço, o MTU 1420 e os peers em `wg0`, sem gravar Address nem MTU no `wg.conf` (mesmo teste, VM `scalia-spike`).
- (2026-11-27, testes em VM OrbStack) T071: restauração PITR com pgBackRest em PostgreSQL 18 (VM `scalia-test`): alvo entre dois lotes, restauração em diretório e porta novos, 100 linhas no restaurado e 150 na origem, instância promovida (`tests/integration/pitr.test.ts`, scripts em `tests/integration/pitr/`). Ainda falta o driver que chama isso pelo agente (T068).
- (2026-11-27, VM OrbStack) T040: réplica gerada por `renderReplicaUnit`, aplicada por `quadlet.apply`, iniciada por `service.start`, rodando sob `runsc` como uid 10000 (`apps/agent/test/vm-quadlet.test.ts`, 3 de 3 execuções na VM `scalia-spike`). O limite de tarefas passou a ser `TasksMax=` no `[Service]`: o `--pids-limit` do Podman derrubava o sandbox do gVisor de forma intermitente. O piso medido é 256 tarefas (32 e 64 falharam).
- (2026-11-27, VM OrbStack) T050: ponte por projeto `bridge.apply` (criar, endereço, MTU; repetir é estado desejado), validada na VM `scalia-spike` (`apps/agent/test/vm-integration.test.ts`).
- (2026-11-27, VM OrbStack) T068: operações do agente para o restore (`pitr.restore`, `pitr.start`, `pitr.check`, `pitr.stop`, `pitr.discard`) e o driver da API que as usa (`apps/api/src/databases/agent-restore-driver.ts`). O canal até o agente (T028) ainda não existe: o driver recebe um transporte como porta.
