# Implementation Plan: Fundação do Scalia (Fase 1 / MVP)

**Branch**: `001-foundation-mvp` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/001-foundation-mvp/spec.md`

## Summary

Entregar o MVP interno: painel (API + SPA) que grava estado desejado; agente nas VMs bootc que converge esse estado sem depender do painel; deploy por imagem assinada com rolling e rollback; rede isolada por projeto; segredos com envelope encryption; Postgres opcional com PITR no S3 da organização; logs e métricas ao vivo; gestão de VMs. Decisões técnicas nos ADRs 002–004, 006–010, 012, 014, 018–020, 022–026, 028–031 de `ADRs — PaaS seguro self-hosted.md`.

## Technical Context

**Language/Version**: TypeScript em Bun (ADR-003). Exceção possível: worker em Node se alguma lib exigir (registrar em Decisions).

**Primary Dependencies**: Effect (Schema, Layer, Schedule, RPC); `@peculiar/x509` + WebCrypto (CA, ADR-022). No host: Podman + Quadlet + systemd, gVisor (`runsc`), Caddy, WireGuard, nftables, pgBackRest, cosign, Zot, VictoriaLogs, VictoriaMetrics, etcd + Patroni (só banco do painel nesta fase).

**Storage**: Postgres do painel (estado, releases, auditoria, segredos cifrados); S3 da organização (backups); disco local das VMs (volumes de banco, cópia selada de segredos e estado desejado).

**Testing**: `bun test` com Layers em memória para cores e simulador de cluster; integração em VM efêmera bootc (Definição de pronto do PRD). Testes de aceite por FR (`test-plan.md`, gerado na etapa de aceite).

**Target Platform**: VMs Linux com imagem bootc (CentOS Stream ou AlmaLinux); painel como SPA estática + API.

**Project Type**: monorepo com web service (painel), daemon (agente), SPA e imagem de SO.

**Performance Goals**: troca de tráfego ≤ 60 s p50 (SC-005); logs ≤ 5 s e 1.000 linhas/s sem travar a UI (SC-009); VM religa apps ≤ 5 min (SC-003).

**Constraints**: painel fora do caminho das requisições; agente sem portas de entrada; lista fechada de operações; sem Docker nem socket de runtime; nenhuma string de usuário vira shell (FR-063).

**Scale/Scope**: MVP interno: 1 organização, ~5 VMs de app, 3 apps no portão; arquitetura até 50 VMs e 1.000 réplicas (fase 4).

## Constitution Check

`.specify/memory/constitution.md` ainda é o modelo vazio: não há princípios ratificados para checar. Gates aplicados no lugar, a partir de AGENTS.md e dos RNF de segurança (bloqueantes no PRD):

| Gate                                                                      | Status                                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Segredos só por variável de ambiente/arquivo, nunca no código (AGENTS.md) | ✅ ADR-019                                                      |
| Validação de entrada no servidor (AGENTS.md)                              | ✅ Schema na fronteira da API e do agente                       |
| Toda rota autenticada checa autorização (AGENTS.md)                       | ✅ RBAC por escopo em todo procedimento RPC (FR-003)            |
| Sem stacktrace para o cliente em produção (AGENTS.md)                     | ✅ erros tipados com causa e correção (FR-072)                  |
| RNF-01 a RNF-06, RNF-09 (RNF-07 adiado com a interface web)               | ✅ cobertos pelo desenho; validações no spike (Decisions D1–D4) |

Recomendado: rodar `/speckit-constitution` e fixar a seção Stack com o conteúdo de Technical Context.

## Decisions

Incertezas reais, resolvidas no spike da semana 1, antes das tarefas dependentes:

| #   | Incerteza                                                                   | Decisão provisória                                       | Se falhar                                                                |
| --- | --------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------ |
| D1  | Quadlet + `runsc` + `UserNS=auto` + SELinux MCS juntos (ADR-020)            | Usar a combinação                                        | Remover `UserNS=auto` sob gVisor (gVisor já isola o kernel) e documentar |
| D2  | gVisor em bridge por projeto com MTU 1380 e nftables por conjunto (ADR-023) | Usar                                                     | Ajustar MTU / `--network` do runsc                                       |
| D3  | Effect RPC em Bun sobre WebSocket com reconexão e retomada (ADR-009)        | Usar para agente, SPA e API                              | HTTP long polling como fallback do mesmo contrato                        |
| D4  | Zot com referrers do cosign e mTLS por certificado de VM (ADR-026)          | Usar                                                     | Distribution + verificação só no agente                                  |
| D5  | Redação de segredos nos logs da própria plataforma, pelo evlog (ADR-034; logs de aplicações não são redigidos)      | Usar                                                     | Redação no agente antes do Vector                                        |
| D6  | Seleção de TPM: `systemd-creds` nos hosts de controle sem vTPM              | Fallback LUKS documentado (ADR-019)                      | —                                                                        |
| D7  | Operações longas na fase 1 sem DBOS (ADR-018)                               | Registros de operação com fase, avançados por reconciler | —                                                                        |

## Interfaces

Interface web adiada (ver `docs/debt.md`). A CLI e a API usam o mesmo `PanelRpc`.

| Kind    | Name / route                                 | Frame or contract                    | Auth (who may use it)                   | FRs                           |
| ------- | -------------------------------------------- | ------------------------------------ | --------------------------------------- | ----------------------------- |
| command | `scalia login`/`logout`                        | [contracts/rpc.md](contracts/rpc.md) | público → OIDC device flow + 2FA        | FR-002, FR-070                |
| command | `scalia org`/`project`/`env`/`member`/`token`  | [contracts/rpc.md](contracts/rpc.md) | conforme papel                          | FR-001, FR-003, FR-004        |
| command | `scalia deploy`/`rollback`/`releases`/`status` | [contracts/rpc.md](contracts/rpc.md) | deployer+ altera, viewer lê             | FR-010–FR-014, FR-072         |
| command | `scalia logs`/`metrics`                        | [contracts/rpc.md](contracts/rpc.md) | membros do projeto                      | FR-071                        |
| command | `scalia secret`                                | [contracts/rpc.md](contracts/rpc.md) | admin+ escreve, secret-reader revela    | FR-040–FR-042                 |
| command | `scalia storage`/`db`/`restore`                | [contracts/rpc.md](contracts/rpc.md) | admin+                                  | FR-050–FR-055                 |
| command | `scalia vm`                                    | [contracts/rpc.md](contracts/rpc.md) | owner/admin da org                      | FR-060–FR-062                 |
| command | `scalia domain`                                | [contracts/rpc.md](contracts/rpc.md) | admin+                                  | FR-030, FR-031                |
| command | `scalia audit`                                 | [contracts/rpc.md](contracts/rpc.md) | owner/admin                             | FR-074                        |
| API     | Painel RPC (`PanelRpc`)                      | [contracts/rpc.md](contracts/rpc.md) | sessão ou token de API, RBAC por escopo | FR-001–FR-074                 |
| API     | Agente RPC (`AgentRpc`)                      | [contracts/rpc.md](contracts/rpc.md) | mTLS com certificado de VM (24 h)       | FR-060–FR-064, FR-013, FR-014 |
| API     | Registro de VM                               | [contracts/rpc.md](contracts/rpc.md) | token de uso único                      | FR-060                        |

## Modules

Repositório sem código ainda: todos os módulos são novos.

| Module        | Reuse / new | Path                                         | Notes                                                                                                                                            |
| ------------- | ----------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contratos     | new         | `packages/contracts`                         | Schemas + `RpcGroup` de painel e agente; fonte única de tipos (ADR-003, ADR-009)                                                                 |
| Domínio       | new         | `packages/domain`                            | Entidades de [data-model.md](data-model.md), erros tipados com causa/correção                                                                    |
| Testkit       | new         | `packages/testkit`                           | Layers em memória, simulador de cluster                                                                                                          |
| Control plane | new         | `apps/api`                         | API RPC, RBAC, auditoria, cores (Projetos, Deploy, Rede, Segredos, Dados, VMs, Domínios), scheduler, reconcilers, operações com fase             |
| Agente        | new         | `apps/agent`                                 | `agent-net` (RPC, validação, cosign, DNS interno) e `agent-exec` (Quadlet, nftables, Caddy admin, WireGuard), reconciler local, segredos selados |
| CLI           | new         | `apps/cli`                                   | `scalia`, binário único, cliente fino do `PanelRpc`; interface web adiada                                                                          |
| Imagem bootc  | new         | `images/bootc`                               | Containerfile das VMs de app/borda, controle e testemunha                                                                                        |
| Borda (edge) | new (papel, não app) | `apps/api/src/network/caddy.ts` (gera a config) e `apps/agent/src/exec/caddy.ts` (aplica) | Papel `edge` de VM de app (ADR-025): Caddy e cloudflared rodam na imagem `images/bootc/app`; não tem pacote próprio |
| Instalação    | new         | `apps/api` (comando `scalia init`) | CA raiz offline, KEK + Shamir, primeiro admin                                                                                                    |

## Project Structure

### Documentation (this feature)

```text
specs/001-foundation-mvp/
├── spec.md
├── plan.md
├── data-model.md
├── contracts/rpc.md
└── checklists/requirements.md
```

### Source Code (repository root)

```text
packages/
├── contracts/
├── domain/
└── testkit/
apps/
├── api/
├── agent/
└── cli/
images/
└── bootc/
```

**Structure Decision**: monorepo Bun com workspaces; um contrato compartilhado entre painel, SPA e agente.
