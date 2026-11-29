# Telas da web (fases 1 a 4)

Data: 2026-11-27 · Escopo: mapa das telas, sem desenho · Status: rascunho para revisão

## 1. Introdução

A web é o segundo cliente do mesmo `PanelRpc` (contrato v1, `packages/contracts/src/panel.ts`). A CLI é o primeiro. Nenhuma tela cria procedimento novo: quando falta um, está na seção 5 como lacuna.

Fontes lidas, nesta ordem:

- `PRD — PaaS seguro self-hosted.md` (personas, jornadas, RF, RNF, fases)
- `ADRs — PaaS seguro self-hosted.md` (ADR-001 a ADR-036)
- `specs/001-foundation-mvp/spec.md`, `data-model.md`, `plan.md`, `contracts/rpc.md`, `tasks.md`
- `packages/contracts/src/panel.ts` (46 procedimentos)
- `docs/debt.md`
- `apps/cli/src/commands/` e `apps/cli/src/rpc-client.ts`

Idioma da interface: inglês (spec, Assumptions). Este documento é em português.

Convenções:

- Papéis: `owner`, `admin`, `deployer`, `viewer`, `secret-reader` (RF-03). `admin+` = owner e admin. `deployer+` = owner, admin e deployer. `viewer+` = qualquer papel no escopo.
- `a definir` = a fonte não diz quem pode. Ver D-5.
- Abreviações de rota: `{p}` = `/orgs/:orgId/projects/:projectId`; `{e}` = `{p}/envs/:envId`; `{s}` = `{e}/services/:serviceId`.

## 2. Mapa de telas

Total: 31 telas. Fase 1: 18. Fase 2: 9. Fase 3: 3. Fase 4: 1.

| ID | Tela | Rota | Finalidade | PanelRpc (lê / escreve) | Papéis | Fase | Origem |
|---|---|---|---|---|---|---|---|
| S01 | Entrar | `/login` (2FA em `/login/2fa`) | Entrar por SSO e pedir o segundo fator | Nenhum no PanelRpc (Better Auth) | Público | 1 | RF-02, FR-002, ADR-036 |
| S02 | Aprovar login de dispositivo | `/device` | Aprovar o login da CLI no navegador | Nenhum no PanelRpc (Better Auth, device flow) | Usuário com 2FA | 1 | ADR-036, FR-070, RF-02 |
| S03 | Conta e segurança | `/account/security` | Configurar o 2FA e ver sessões | Nenhum no PanelRpc (Better Auth, twoFactor) | Qualquer usuário | 1 | RF-02, ADR-036 |
| S04 | Projetos | `/orgs/:orgId/projects` | Listar projetos com papel e criar projeto | lê: `org.get`, `project.list`; escreve: `project.create` | Lista: `viewer+`. Criar: a definir | 1 | RF-01, RF-03, FR-001 |
| S05 | Ambientes | `{p}/envs` | Listar e criar ambientes; previews na fase 3 | lê: `env.list`; escreve: `env.create` | Lista: `viewer+`. Criar: a definir | 1 | RF-01, FR-001; RF-17 (fase 3) |
| S06 | Serviços do ambiente | `{e}/services` (criar em `{e}/services/new`) | Listar serviços e criar um com porta, réplicas, health check e classe de recurso | lê: nenhum (G-01); escreve: `service.create` | Lista: `viewer+`. Criar: `deployer+` (assumido, D-5) | 1 | RF-01, RF-11, RF-22, RF-30, RF-65 |
| S07 | Serviço | `{s}` | Ver o estado, editar configuração e publicar imagem por digest | lê: `service.get`; escreve: `service.update`, `deploy.start`; acompanha: `operation.watch` | Lê: `viewer+`. Publica: `deployer+`. Edita: a definir | 1 | RF-10, RF-11, RF-22, RF-65, FR-010, FR-013 |
| S08 | Releases e rollback | `{s}/releases` | Listar releases retidas e voltar para uma delas | lê: `release.list`; escreve: `deploy.rollback`; acompanha: `operation.watch` | Lê: `viewer+`. Rollback: `deployer+` | 1 | RF-12, FR-012, Jornada 4 |
| S09 | Logs e métricas | `{s}/logs` (aba métricas em `{s}/metrics`) | Logs ao vivo filtrados por release e réplica; métricas por réplica | lê: `logs.tail` (stream), `logs.query`, `metrics.query` | Membro do projeto (`viewer+`) | 1 | RF-62, FR-071, ADR-034, US7 |
| S10 | Domínios | `{s}/domains` | Ver subdomínio automático, associar domínio próprio, mostrar o TXT, verificar e remover | lê: nenhum (G-02); escreve: `domain.add`, `domain.verify`, `domain.remove` | `admin+` (plano, `scalia domain`) | 1 | RF-30, RF-31, FR-031, US8 |
| S11 | Segredos do projeto | `{p}/secrets` | Listar metadados, criar ou versionar e apagar segredos | lê: `secret.list`; escreve: `secret.set`, `secret.delete`; revela: `secret.reveal` (fase 2) | Escreve: `admin+`. Revela: `secret-reader`. Lista: a definir | 1 | RF-40, RF-41, FR-040, FR-041 |
| S12 | Armazenamento | `/orgs/:orgId/storage` | Conectar S3 compatível, testar, listar e remover | lê: `storage.list`; escreve: `storage.connect`, `storage.validate`, `storage.remove` | `admin+` (plano, `scalia storage`) | 1 | RF-49, FR-053, FR-054, ADR-030 |
| S13 | Banco gerenciado | `{e}/databases/:databaseId` (criar em `{e}/databases/new`) | Criar banco no ambiente, ver backup e WAL, apagar | lê: `database.get` (lista: G-03); escreve: `database.create`, `database.delete` | `admin+` (plano, `scalia db`) | 1 | RF-42, RF-43, FR-050, FR-051, FR-055, RNF-12 |
| S14 | Restauração | `{e}/databases/:databaseId/restore` | Escolher o momento, criar instância nova, validar e confirmar ou descartar a troca | escreve: `database.restore`, `restore.confirm`, `restore.discard` | `admin+` (plano). Jornada 8 diz "dev ou admin" (D-5) | 1 | RF-43, RNF-12, FR-052, US5, Jornada 8 |
| S15 | VMs | `/orgs/:orgId/vms` | Listar VMs com papel e estado; emitir token de registro | lê: `vm.list`; escreve: `vm.createRegistrationToken` | `owner`, `admin` (plano, `scalia vm`) | 1 | RF-50, RF-57, FR-060, US6 |
| S16 | VM | `/orgs/:orgId/vms/:vmId` | Ver capacidades e desvio de imagem; cordon, drain, manutenção e descomissionar | lê: `vm.get`; escreve: `vm.cordon`, `vm.uncordon`, `vm.drain`, `vm.maintenance`, `vm.decommission` | `owner`, `admin` | 1 | RF-57, RF-51, FR-061, FR-062, US6 |
| S17 | Membros | `/orgs/:orgId/members` e `{p}/members` | Adicionar, trocar papel e remover membros da organização e do projeto | lê: nenhum (G-04); escreve: `member.set`, `member.remove` | Organização: `owner` (regra do último owner). Projeto: a definir | 1 | RF-03, FR-003, FR-001, US2 |
| S18 | Tokens de API | `/orgs/:orgId/tokens` | Criar token com escopo, papel e expiração obrigatória; revogar | lê: nenhum (G-05); escreve: `apiToken.create`, `apiToken.revoke` | A definir (D-5) | 1 | RF-04, FR-004, ADR-036 |
| S19 | Auditoria | `/orgs/:orgId/audit` | Consultar e exportar eventos por escopo, ação e período | lê: `audit.query`; exporta: `audit.export` | `owner`, `admin` (plano) | 2 | RF-05, FR-074, Jornada 7 |
| S20 | Cotas do projeto | `{p}/settings/quotas` | Ver e definir cotas de CPU, memória, réplicas e storage | nenhum (G-18) | A definir | 2 | RF-06, RF-59 |
| S21 | Pools de VM | `/orgs/:orgId/pools` | Criar e ver pools da organização; restringir uso por projeto e ambiente | nenhum (G-17) | `owner`, `admin`, `infra-admin` (D-10) | 2 | RF-58, RF-57, RF-59, ADR-031 |
| S22 | Ondas de patch | `/orgs/:orgId/patches` | Ver onda, canário, drain por VM e relatório | nenhum (G-19) | `owner`, `admin` (Jornada 6) | 2 | RF-54, RF-53, ADR-018 |
| S23 | Conexões entre projetos | `/orgs/:orgId/links` | Pedir, aprovar e revogar acesso de um projeto a um serviço e porta de outro | nenhum (G-20) | Admin do projeto consumidor pede; admin do projeto dono aprova (ADR-023) | 2 | RF-36, ADR-023 |
| S24 | Integração Cloudflare | `/orgs/:orgId/integrations/cloudflare` | Conectar conta com token de escopo mínimo; escolher zona; ver registros gerenciados | nenhum (G-21) | `owner`, `admin` (a definir) | 2 | RF-37, RF-32, RF-33, ADR-027, ADR-011 |
| S25 | Borda do serviço | `{s}/edge` | Regras de IP, limites de corpo e tempo, cabeçalhos, redirecionamentos, bloqueio por caminho e método | nenhum (G-22) | `admin+` (a definir) | 2 | RF-34, RF-38, RF-39, ADR-033 (ver D-9) |
| S26 | Registries | `/orgs/:orgId/registries` | Conectar registry externo; ver modo (importar ou confiança direta) e imagens | nenhum (G-23) | `owner`, `admin` (a definir) | 2 | RF-66, ADR-035 |
| S27 | Aprovações | `/orgs/:orgId/approvals` | Aprovar ou recusar ação sensível de outra pessoa (exec, mudança de política de pool) | nenhum (G-24) | Segundo papel (a definir, D-5) | 2 | RF-56, ADR-007, ADR-031 |
| S28 | Importar Compose | `{p}/import` | Enviar Compose, ver tradução por serviço e campos recusados | nenhum (G-25) | `deployer+` (a definir) | 3 | RF-15, ADR-015 |
| S29 | Conectar repositório | `{p}/connect` | Conectar repositório, ver plano detectado (serviços, portas, banco sugerido) | nenhum (G-26) | `deployer+` (a definir) | 3 | RF-13, RF-14, Jornada 1, ADR-016 |
| S30 | Volumes | `{e}/volumes` | Criar volume gerenciado com backup e ver último backup | nenhum (G-27) | `admin+` (a definir) | 3 | RF-46, ADR-030 |
| S31 | Escala | `{s}/scale` | Réplicas mínimas, `min_available` e autoscaling por CPU, requisições, latência ou fila | `service.update` (só réplicas); autoscaling: nenhum (G-28) | `deployer+` (a definir) | 4 | RF-23, RF-24, RNF-24 |

### 2.1 Telas do protótipo fora de S01 a S31

O protótipo tem telas que a lista acima não cobre (frames no canvas `tAq7hTzYlC`):

- Dashboard (`9xI28jo4cm`), Settings · General (`Hr8iJ__xT7`), Project · Overview (`voQ3RaajeS`), Server · Overview (`RNa8cYeYcG`) e Server · Services (`9MrOHcyenO`): cobertas pela spec (FR-031 a FR-033, FR-061), sem S-number próprio.
- Monitors (`7gSNKhmA4v`): fora da fase 1 pela spec (FR-034 "em breve"); ver C-07.
- Assistente de novo projeto (3 passos) e drawers de serviço e de banco: estados nas seções 3.2 (S06, S07, S13, S14).
- Drawer de deploy (`46jL4UPz6C`) e deploy falho (`qeQzqb1auM`): fluxo de S07.
- Fluxo 1 a 11 (faixas de rótulo) e Logo · Scalia (F1): referência, sem tela.
- Faltam no canvas: a página S13 (o id `wONGdO0nMi` citado na spec não existe) e a tela S23 (Conexões). Ver spec.md, Conflicts C-16.

## 3. Estados por tela

### 3.1 Valem para todas as telas

- Sessão expirada (401): volta para `/login`.
- Sem permissão (403): diz qual papel falta e quem pode dar acesso. A negação é registrada (FR-003).
- Erro tipado: sempre causa e correção (FR-072, `Explained` no contrato). Sem stacktrace em produção (AGENTS.md).
- Erro de campo (`ValidationError`): mensagem junto do campo, com o motivo.
- Conflito (`SlugTaken`, `HostTaken`): nome em uso, com a correção.
- Reenvio (`DuplicateRequest`): mostrar o resultado original, não erro (rpc.md).
- Painel fora do ar: tela de erro com causa. Os apps seguem no ar (RNF-11, FR-064). A tela não promete gravação que não pode fazer.
- Convergindo: mudança gravada e ainda não aplicada na VM (ADR-002). Nunca mostrar "concluído" antes da convergência.
- Operação longa: mostrar a fase atual (`pending → scaling_new → health_wait → shifting_traffic → done`; falha vai para `rolling_back`) (ADR-018, data-model).
- Stream caiu: aviso de reconexão e retomada, sem perder a posição (ADR-009, D3).
- Os textos da causa e da correção vêm do servidor. A tela não inventa a correção.

### 3.2 Por tela

- **S01 Entrar.** Carregando: botão desligado durante o envio. Erro: credencial ou SSO recusado, com correção. Específicos: 2FA pendente (tela de código); 2FA ausente (leva a S03); código expirado.
- **S02 Aprovar dispositivo.** Específicos: código expirado; código inválido; usuário sem acesso à organização; 2FA ausente; sucesso ("CLI conectada").
- **S03 Conta e segurança.** Vazio: 2FA não configurado, com aviso (RF-02 exige 2FA). Erro: falha ao ativar 2FA, com correção.
- **S04 Projetos.** Vazio: "Nenhum projeto". Usuário sem papel em nenhum projeto vê vazio com orientação para pedir acesso (US2: só vê projetos com papel). Erro: `SlugTaken`; slug fora de `[a-z0-9-]{3,40}`.
- **S05 Ambientes.** Vazio: "Crie prod ou staging". Erro: nome repetido no projeto. Fase 3: previews em lista separada, com TTL (RF-17). Previews não herdam segredo de produção (ADR-019).
- **S06 Serviços.** Vazio: nenhum serviço no ambiente. Erro: porta fora de 1 a 65535; réplicas menores que 1; classe `custom` fora de 100 a 4000 millicores e 128 a 8192 MiB (data-model). Fase 3: tipo `worker`, `cron` ou `job` (RF-19). Fase 4: isolamento `microvm` ou `dedicated`, com erro explicativo se a VM não tem KVM (RF-25); recurso `docker` só em `microvm` ou `dedicated` (ADR-021).
- **S07 Serviço.** Vazio: "Nenhuma release. Publique uma imagem por digest." Erros de `deploy.start`: `ImageNotDigest` (tag no lugar de digest); `SignatureInvalid` (assinatura inválida); `NoCapacity` (fica pendente, mostrando o recurso que falta). Health check falhou: release N+1 marcada como falha, tráfego segue na N, com causa (US1, SC-006). Dois deploys no mesmo serviço: o segundo espera ou é recusado (Edge cases). Fase 2: modo de exposição `direct`, `tunnel` ou `tunnel` com Access (ADR-011); alerta visível de CVE crítica (decisão do PRD). Fase 3: fase de migração (RF-16); exportar `platform.config` (RF-63). Segredo removido em uso: aviso na próxima publicação (Edge cases). Fase 4: escala fica em S31.
- **S08 Releases.** Vazio: nenhuma release retida. Erro: `ReleaseNotRetained` (fora das últimas 10 retidas; a correção é escolher uma listada). Rollback em andamento: `rolling_back`. Rollback com health check falho: release anterior segue, com causa (FR-011).
- **S09 Logs e métricas.** Vazio (logs): "Sem linhas. O app pode estar parado. Não há histórico de logs (ADR-034)." Vazio (métricas): sem dados no período. Erro: `RateLimited`, com correção. Desconectado: "reconectando", sem perder a posição. Volume alto: aviso de linhas antigas descartadas (ADR-034). Métricas: histórico de 30 dias (FR-071). Sem permissão: não é membro do projeto, negado (US7 #3).
- **S10 Domínios.** Vazio: só o subdomínio automático (FR-030). Estados do domínio (data-model): `pending_verification` (mostra o TXT a criar, US8 #1), `verified`, `issuing`, `active`, `renewing`, `renewal_failed`. Erro: `NotVerified` (TXT não encontrado; correção: publicar o TXT e verificar de novo). `HostTaken` (domínio já usado por outro serviço ou projeto). Alerta: certificado a 21 dias do vencimento com renovação falha (US8 #3, FR-031).
- **S11 Segredos.** Vazio: nenhum segredo. Erro: nome fora de `[A-Z_][A-Z0-9_]*`. Depois de salvar, mostra só nome, escopo e versão: o valor não volta (`SecretMeta`). Revelar (fase 2): só com 2FA recente (`RecentMfaRequired`, RF-41), registrado na auditoria. Referência a secret manager externo (fase 2, RF-48): mostra o vínculo, nunca o valor.
- **S12 Armazenamento.** Vazio: nenhum storage. Sem ele, não se cria banco fora de preview (`StorageRequired`, FR-054). Teste de conexão: mostra a operação que falhou (gravar, ler, listar, apagar) (`StorageTestFailed`, US5 #2). Sem Object Lock: aviso de que o backup pode ser apagado com a credencial (ADR-030). Remover em uso: `InUse`, com a lista do que depende dele. Teste periódico falhou: alerta ao dono (FR-055).
- **S13 Banco.** Vazio: nenhum banco no ambiente. Erro: `StorageRequired`, com link para S12. Ambiente preview: "sem backup" (FR-050). Mostra idade do último backup e atraso do WAL frente ao RPO de 5 min (FR-051, FR-055). Storage inacessível: banco segue no ar, alerta visível (Edge cases). Fase 2: opção de réplicas com failover (RF-42, ADR-029). Fase 3: resultado do teste semanal de restore (RF-44). Fase 4: escolha de outro banco (RF-47).
- **S14 Restauração.** Estados do `RestoreJob`: `pending`, `restoring`, `validating`, `awaiting_confirmation`, `switched`, `discarded`. Específico: em `awaiting_confirmation` mostra a instância nova e o momento, e só troca com confirmação explícita (FR-052, US5 #4). Momento fora da janela: `OutsideRetention` (correção: escolher momento dentro da janela). Painel reiniciou no meio: mostra "retomando" e não cria instância duplicada (US5 #5). Fase 3: clone para preview com dados mascarados (RF-45).
- **S15 VMs.** Vazio: nenhuma VM; emitir token de registro. Token: mostrado uma vez, com validade. Token usado não serve de novo (FR-060). Estados (data-model): `registering`, `ready`, `cordoned`, `draining`, `maintenance`, `decommissioned`, `unreachable` (sem contato por mais de 60 s), `drift`.
- **S16 VM.** Drain bloqueado: `DrainWouldBreakAvailability` (mostra a causa e a correção que o servidor devolve). Desvio de imagem: sinalizado (FR-061). Descomissionar: confirmação; depois a VM não conecta mais (US6 #3). Sem contato por mais de 60 s: "sem contato". Sair da manutenção: sem procedimento (G-14). Fase 2: nota de postura e scans (RF-52, RF-53; G-29).
- **S17 Membros.** Erro: `LastOwner` (correção: promover outro owner antes). Usuário não encontrado: a busca por usuário não existe no contrato (G-04). Papel fora da lista: `ValidationError`.
- **S18 Tokens de API.** Vazio: nenhum token. Token: mostrado uma vez, com aviso para copiar agora. Erro: `ExpiryRequired` (informe a expiração). Token expirado ou revogado: aparece como inativo e é recusado (US2 #6).
- **S19 Auditoria (fase 2).** Vazio com filtros: "Nenhum evento com esses filtros." Exportação: em andamento e pronta. Negações aparecem como evento (FR-003). Ações de cordon e uncordon ainda não registradas (T086 em tasks.md).
- **S20 Cotas (fase 2).** Cota atingida: erro com a cota, o uso atual e a correção (RF-65). Sem cota definida: "sem limite".
- **S21 Pools (fase 2).** Vazio: pool sem VM. Pool dedicado não recebe carga de outra organização (ADR-031). Pool da plataforma não é editado pela organização. Mudança de política pede aprovação (S27). Sem VM capaz: erro com causa.
- **S22 Ondas de patch (fase 2).** Estados: canário, ondas, drain, relatório. Uma onda por vez (ADR-018). Falha: rollback automático e pausa (Jornada 6). CVE crítica: aviso visível (decisão do PRD). Vazio: nenhuma onda.
- **S23 Conexões (fase 2).** Estados: pedido, aprovada, recusada, revogada (removida no próximo ciclo), expirada quando há prazo. Preview tentando produção: recusado (ADR-023). Mostra serviço e porta, nunca projeto inteiro.
- **S24 Cloudflare (fase 2).** Token com permissão demais: recusado com correção (ADR-027). Global API Key: recusada. Registro com o mesmo nome já existe: conflito explicado, nunca sobrescrito (ADR-027). Desconectar: não apaga registros sem confirmação. API da Cloudflare fora: mudança de domínio espera; o tráfego segue.
- **S25 Borda (fase 2).** CIDR inválido: recusado antes de chegar à borda, com correção (ADR-033). Conflito de precedência entre escopos: explicado. Lista de permissão restrita: tudo fora dela é recusado (ADR-033). IP real atrás da Cloudflare: aviso se a lista de proxies confiáveis estiver desatualizada. Mudanças auditadas.
- **S26 Registries (fase 2).** Vazio. Credencial: nunca exibida (ADR-035). Tag que mudou de digest: aviso (ADR-035). Modo direto: imagem sem assinatura válida recusada com causa (ADR-035). Registry privado fora da malha: recusado.
- **S27 Aprovações (fase 2).** Estados: pendente, aprovada, recusada. Quem pediu não aprova o próprio pedido (leitura de RF-56: duplo controle). Vazio.
- **S28 Importar Compose (fase 3).** Campo recusado (`privileged`, bind mount, socket): erro com motivo e alternativa (RF-15, ADR-015). Imagem de banco: sugere banco gerenciado (ADR-015). Tradução parcial: mostra o que foi traduzido. Vazio: nenhum arquivo.
- **S29 Conectar repositório (fase 3).** Detecção falhou: erro com causa e correção (RF-65). Plano (serviços, portas, banco sugerido) antes do deploy (Jornada 1). Campo definido em `platform.config` fica bloqueado no painel, com indicação (ADR-016). Build falhou: tráfego não muda.
- **S30 Volumes (fase 3).** Vazio. Sem storage: recusa com orientação (RF-49). Backup falhou: alerta ao dono (RF-46).
- **S31 Escala (fase 4).** Sem VM capaz para as réplicas: erro explicativo (RF-23, ADR-021). Réplicas com `min_available`: aviso se uma VM cair e o mínimo não for mantido. Autoscaling: mostra a regra ativa e os limites. Vazio: réplicas fixas.

## 4. Navegação

- **Menu principal (lateral):** Projetos (S04); Armazenamento (S12, `admin+`); VMs (S15, `owner`/`admin`); Membros (S17); Tokens (S18); Auditoria (S19, fase 2); Pools (S21, fase 2); Patches (S22, fase 2); Conexões (S23, fase 2); Integrações (S24, fase 2); Registries (S26, fase 2); Aprovações (S27, fase 2); Conta (S03).
- **Seletor de organização:** oculto no MVP, porque o MVP tem uma organização (spec, Assumptions). Ver D-12.
- **Caminho principal:** Organização → Projeto (S04) → Ambiente (S05) → Serviço (S06 e S07).
- **Abas do serviço:** Visão geral (S07); Releases (S08); Logs e métricas (S09); Domínios (S10); Borda (S25, fase 2); Escala (S31, fase 4).
- **Abas do projeto:** Ambientes (S05); Segredos (S11); Membros (S17); Cotas (S20, fase 2); Importar (S28, fase 3); Conectar (S29, fase 3).
- **Abas do ambiente:** Serviços (S06); Bancos (S13); Volumes (S30, fase 3); Previews (dentro de S05, fase 3).
- **Banco:** Restaurar (S14).
- **Migalhas:** Organização / Projeto / Ambiente / Serviço, cada item clicável.
- **Saltos entre telas:** banco sem storage leva a S12; deploy com sucesso fica em S07 com a release nova; domínio pendente mostra o TXT em S10; drain de VM mostra a operação em S16; restauração termina em S14.
- **Permissão no menu:** item sem permissão some ou fica desabilitado com motivo (D-6).

## 5. Cobertura da CLI e lacunas

### 5.1 O que a CLI já cobre

A CLI liga 20 dos 46 procedimentos (lista literal em `apps/cli/src/rpc-client.ts`). Os outros 26 ficam como "não oferecidos" ou sem comando.

| Comando CLI | Tela equivalente | Tags ligadas | Situação |
|---|---|---|---|
| `login`, `logout`, `whoami` | S01, S02, S03 | nenhuma | Stubs ("não conectado") |
| `project` | S04 | `project.list`, `project.create` | Ligado |
| `env` | S05 | `env.list`, `env.create` | Ligado (sem preview) |
| `member` | S17 | `member.set`, `member.remove` | Ligado |
| `token` | S18 | `apiToken.revoke` | Criar não ligado (`create` pede entrada) |
| `secret` | S11 | `secret.set`, `secret.reveal` | Parcial (sem list e delete) |
| `storage` | S12 | `storage.list`, `storage.remove` | Parcial (sem connect e validate) |
| `restore` | S14 | `restore.confirm` | Parcial (sem pedido e descarte) |
| `vm` | S15, S16 | `vm.list`, `vm.get`, `vm.cordon`, `vm.drain`, `vm.maintenance`, `vm.decommission` | Ligado; token de registro e uncordon não |
| `audit` | S19 | `audit.query`, `audit.export` | Ligado (a tela é fase 2) |
| `service`, `deploy`, `rollback`, `releases`, `status` | S06, S07, S08 | nenhuma | Não ligado (RPC existe) |
| `logs`, `metrics` | S09 | nenhuma | Não ligado (RPC existe) |
| `db` | S13 | nenhuma | Não ligado (RPC existe) |
| `domain` | S10 | nenhuma | Não ligado (RPC existe) |
| `org` | nenhuma | nenhuma | Comando não existe (a spec pede `scalia org`) |

### 5.2 Telas que não existem em lugar nenhum

- S20 a S30: sem procedimento no PanelRpc e sem comando na CLI.
- S31: só em parte (`service.update` troca réplicas fixas; sem autoscaling).
- S01 a S03 existem na API (Better Auth, T047), mas fora do PanelRpc.

### 5.3 Lacunas (procedimentos, campos e telas sem contrato)

Cada lacuna está numerada para referência. Total: 32.

- G-01: `service.list` (S06, S07). Sem listagem de serviços do ambiente.
- G-02: `domain.list` (S10).
- G-03: `database.list` (S13).
- G-04: `member.list` e busca de usuário por e-mail (S17). `member.set` pede `userId`, e a tela não tem como achá-lo.
- G-05: `apiToken.list` (S18).
- G-06: `operation.get` ou `operation.list` (S07, S08). Só há o stream `operation.watch`; sem ele a tela não retoma a operação ao recarregar (FR-013).
- G-07: `restore.list` (S14). O data-model tem histórico de restores.
- G-08: `org.list` (menu, S04). Também falta criar organização; hoje é `scalia init` (ADR-024).
- G-09: excluir projeto, ambiente e serviço (S04 a S07). Não há procedimento.
- G-10: campos de banco: `last_backup_at`, `wal_lag_s`, engine, réplicas (S13, S14; FR-055, RF-42, RF-47). `DatabaseCreateRequest` só tem versão e classe.
- G-11: campos de serviço: isolamento (RF-25), tipo `worker`/`cron`/`job` (RF-19), migração (RF-16), modo de exposição (ADR-011) (S06, S07). O `Service` do contrato não tem esses campos.
- G-12: campos de ambiente: modo de exposição, TTL de preview e banco de seed (S05; RF-17, ADR-011).
- G-13: escopo de segredo só aceita `org` e `project`. A spec pede organização, projeto, ambiente e serviço (S11; D-4).
- G-14: sair da manutenção de VM. `vm.maintenance` não tem saída no contrato (tasks.md, T075) (S16).
- G-15: `logs.query` aceita `since`, o que sugere histórico, mas ADR-034 não tem histórico (S09; D-8).
- G-16: `metrics.query` pede `series` como texto, sem lista de séries definida (S09).
- G-17: procedimentos de pools (S21; RF-58, ADR-031).
- G-18: procedimentos de cotas (S20; RF-06, RF-59).
- G-19: procedimentos de ondas de patch, e `patch` em `Operation.kind` (S22; RF-54).
- G-20: procedimentos de conexões entre projetos (S23; RF-36).
- G-21: procedimentos de integração Cloudflare (S24; RF-37, RF-32, RF-33).
- G-22: procedimentos de regras de borda (S25; RF-34, RF-38, RF-39).
- G-23: procedimentos de registries (S26; RF-66).
- G-24: procedimentos de aprovação de duplo controle (S27; RF-56).
- G-25: importação de Compose (S28; RF-15).
- G-26: conexão de repositório e plano de deploy (S29; RF-13, RF-14).
- G-27: volumes gerenciados (S30; RF-46).
- G-28: réplicas com `min_available` e autoscaling (S31; RF-23, RF-24).
- G-29: postura e CVE por VM (S16; RF-52, RF-53).
- G-30: exportar `platform.config` (S07; RF-63).
- G-31: restauração para clone de preview com mascaramento (S14; RF-45). Também falta o resultado do teste semanal de restore (S13; RF-44).
- G-32: filtro de auditoria por pessoa (S19). Jornada 7 pede "quem fez cada deploy".

### 5.4 Decisões em aberto

- D-1: fonte de design. Agora o protótipo Doop "Design System" (canvas `tAq7hTzYlC`, https://design.beyondthebytes.com.br/c/tAq7hTzYlC) é a fonte: 46 frames de componente, temas claro e escuro e as telas S01 a S31 mais os fluxos. Status: a confirmar por um humano. A spec já lista D-1 como fechada e diz 26 componentes (spec.md, Conflicts C-01).
- D-2: entrada da web no MVP. O PRD põe RF-60 e RNF-07 no MVP (fase 1). A spec 001 e `docs/debt.md` adiam a interface e as proteções de navegador para a próxima etapa. Este mapa segue o PRD. Confirmar.
- D-3: idioma. A spec diz inglês para a interface. Confirmar.
- D-4: escopo de segredo. O contrato aceita só `org` e `project`. Ou o contrato ganha `environment` e `service`, ou a tela fica no projeto (S11; G-13).
- D-5: matriz de papéis incompleta. O plano só dá papéis por comando. Faltam: criar projeto e ambiente, editar serviço, membros de projeto, tokens, restauração (Jornada 8 diz "dev ou admin", o plano diz `admin+`), e ver metadados de segredo. Recurso de outra organização: 403 ou 404? Itens marcados "a definir" nas tabelas dependem disso.
- D-6: ação sem permissão. Esconder ou desabilitar com motivo?
- D-7: autenticação do SPA. A sessão do Better Auth precisa valer também no WebSocket do Effect RPC. Com cookie `HttpOnly` e `SameSite=Strict` (RNF-07), definir como o SPA chama o `PanelRpc`. A CLI usa bearer (ADR-036).
- D-8: logs. ADR-034 não tem histórico; `logs.query` com `since` sugere histórico. Manter só o buffer ao vivo, ou manter uma consulta curta? Métricas: 30 dias (FR-071) com série indefinida (G-16).
- D-9: regras de borda. O PRD põe RF-38 e RF-39 na fase 2. ADR-033 põe bloqueio de IP, limite de corpo, cabeçalhos e redirecionamentos na fase 1. S25 segue a fase 2 do PRD; se o ADR valer, a tela entra na fase 1.
- D-10: papel `infra-admin` (ADR-031). Não existe no RF-03, que tem cinco papéis.
- D-11: estado de dados no front. ADR-017 deixa em aberto TanStack Query ou o estado do Effect. Isso muda como as telas tratam carregando e dado antigo.
- D-12: primeira execução e seletor de organização. Sem `org.create`. O MVP tem uma organização (spec, Assumptions). Confirmar que o seletor fica oculto.
- D-13: vocabulário de estado. Definir textos únicos para "convergindo", "sem contato", "desvio", fases de operação e estados de domínio, antes das telas.
- D-14: RNF-22 (1.000 linhas por segundo na web). Adiado (`docs/debt.md`); entra junto com a web.

## 6. Requisitos de navegador (valem para todas as telas)

- CSP estrita no painel (RNF-07). A SPA é estática, sem renderização no servidor (ADR-017).
- Cookie de sessão com `HttpOnly` e `SameSite=Strict` (RNF-07). Ver D-7 para o WebSocket.
- Proteção CSRF em toda mutação (RNF-07).
- Toda mutação leva `idempotencyKey`. Reenvio não aplica duas vezes (FR-014, rpc.md).
- Token de API aparece uma vez, na criação (`apiToken.create`, `vm.createRegistrationToken`).
- Valor de segredo só aparece no reveal, com 2FA recente, e fica registrado na auditoria (RF-41, FR-074).
- Valor de segredo nunca vai para armazenamento local do navegador (FR-040, RNF-06).
- Erros com causa e correção (FR-072). Sem stacktrace em produção (AGENTS.md).
- Campos de texto nunca viram comando de shell (RNF-05).
- Logs de app não são redigidos pela plataforma (ADR-034). Logs da própria plataforma vêm redigidos (FR-042). A tela não pode dizer que logs de app estão redigidos.
- Negações e alterações são auditadas no servidor (FR-003, FR-074). A tela só mostra o resultado.
- Desempenho: primeira carga em até 2 s em 4G; navegação em até 200 ms (RNF-21).
- Teste de intrusão externo antes do lançamento e a cada versão maior (RNF-08).
