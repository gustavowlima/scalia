# Cobertura de estados e fidelidade por tela · 002-web

Data: 2026-11-28 · Tarefas: T052 (estados), T053 (acessibilidade e2e), T054 (fidelidade) · Status: parcial (ver fim). Atualizado no fechamento de lacunas (decisions.md G-1 a G-8): CSP e rolagem, device name e hora, lastSeenAt, placement, logs.query.

## Método

- **Estados**: cada tela lista os estados de `screens.md` §3.2 e `spec.md` §Interfaces. Cada estado é checado contra os testes com a tag `@002-web @SC-002` em `apps/web/test/states.test.tsx`, `states-screens.test.tsx`, `states-more.test.tsx`, `server-detail.test.tsx` e `env-databases.test.tsx`, e contra os e2e. O índice `apps/web/test/states-coverage.test.tsx` aponta cada estado para o seu teste ou para o motivo de seguir aberto.
- **Fidelidade**: o quadro do canvas Doop (`mcp__doop__get_frame_screenshot`, só leitura) foi comparado com a captura de tela do e2e (`specs/002-web/screenshots/e2e-*.png`). Só as telas com comparação feita aparecem como comparadas.
- **Acessibilidade**: `apps/web/test/e2e/a11y.spec.ts`, axe com WCAG 2.2 AA, em tema claro e escuro, em 17 rotas. Resultado por rota em `specs/002-web/screenshots/axe-summary.txt`.
- **Estado de execução**: os cenários end to end (`deploy.spec.ts`, `logs-load.spec.ts`, `a11y.spec.ts`) passam: 36 de 36.

Legenda: **coberto** = há teste com a tag; **aberto** = estado listado sem teste ou sem campo de origem para exibi-lo; **e2e** = passa no navegador.

## Por tela

| Tela | Estados listados | Coberto (testes) | Aberto | Fidelidade ao quadro | Observações |
|---|---|---|---|---|---|
| S01 Entrar `/login`, `/login/2fa` | carregando, SSO recusado, 2FA pendente, 2FA ausente, código expirado, credencial recusada | todos (6+ testes `S01 …`) | — | não comparado | e2e: login com TOTP passa. SSO mostra "SSO not offered yet" (L-1). |
| S02 Dispositivo `/device` | código expirado, código inválido, sem acesso à organização, 2FA ausente, sucesso, pendente | expirado, inválido, sucesso, pendente, "CLI conectada"; nome e hora do pedido (G-5, `device-request.test.tsx`); 2FA ausente (a rota manda para Account > Security antes de mostrar o código, `states-more.test.tsx`); sem acesso à organização (`states-closed.test.tsx`, "S02 device without an organization") | — | não comparado | Sem acesso à organização: a verificação (`GET /api/auth/device`) devolve `organizationAccess` ao dono do código, e a tela mostra causa e correção (pedir convite a um owner) no lugar de Approve/Deny. O servidor recusa a aprovação de quem não tem papel em nenhuma organização (`apps/api/src/auth/device-grant.ts`, `NO_ORGANIZATION`, 403; teste de API em `device-grant.test.ts`). O nome do dispositivo fica vazio até a CLI enviar `device_name`. |
| S03 Conta e segurança `/account/security` | 2FA não configurado, falha ao ativar, sessão atual | não configurado, falha ao ativar, sessão atual (Current) | — | não comparado | Tokens de sessão não vão ao navegador (`auth/session-guard.ts`, testes de API). |
| S04 Projetos `/projects` | vazio, sem papel, SlugTaken, slug inválido | todos | — | **comparado**: layout e linhas batem; faltam os quatro blocos de resumo e o campo Filtro do quadro | e2e (escuro): lista de um projeto. |
| S05 Ambientes `/p/$p` | vazio, nome repetido | vazio; nome repetido (o `Conflict` de `env.create` mostra causa e correção no campo, `states-more.test.tsx`) | — | não comparado | |
| S06 Serviços `…/envs/…` | vazio, porta, réplicas, classe `custom` | todos | — | não comparado | |
| S07 Serviço `/p/$p/e/$e/s/$s` | sem release, tag, ImageNotDigest, SignatureInvalid, NoCapacity, convergindo, done, health falho, deploy concorrente | todos | — | **comparado** com `b_fFtJRYne`: cabeçalho, abas, tabela Serving/State/Image batem. Diferenças: quadro é escuro (e2e claro, tema não fixado no e2e); falta a linha Address (sem origem de domínio nesta tela); a lista de fases não aparece no done (a operação é síncrona no harness). | e2e: deploy por digest → "Live", "Release 1" (passa). |
| S08 Releases `…/releases` | não retida, rolling back, vazio | não retida, rolling back, vazio (`states-more.test.tsx`) | — | não comparado | |
| S09 Logs e métricas `…/logs`, `…/metrics` | vazio, RateLimited, não encontrado, reconectando, linhas descartadas, vazio de métricas | vazio, RateLimited, não encontrado; vazio de métricas (`states-more.test.tsx`); linhas descartadas (e2e `logs-load.spec.ts`); reconectando (`logs-empty.test.tsx`, "S09 logs reconnecting", renderiza o `ReconnectingNotice` de `live-lines.tsx`; o disparo por `onReconnecting` é testado em `stream.test.ts`) | — | **comparado** com `heq5DawJqO`: o quadro traz abas do serviço, Search, filtros e aviso de reconexão; a tela real mostra "Algo deu errado" (ver Observações) | `logs.query` lê a janela que o agente mantém (1.000 linhas por réplica, só em memória); réplica em VM sem contato responde Conflict com causa e correção (G-6). O agente envia a janela (`apps/agent/src/net/logs-push.ts`), e `logs.tail` está implementado (`apps/api/src/rpc/web-logs.ts`). e2e de carga: 1.000 linhas/s, latência de entrada (tecla até o quadro seguinte, 297 quadros em 60 s) mediana 11 ms, p95 43 ms, máx 84 ms, notice de linhas descartadas aparece (passa). |
| S10 Domínios `…/domains` | só subdomínio, estados, NotVerified, HostTaken, alerta de 21 dias | todos | — | não comparado | |
| S11 Segredos `…/secrets` | vazio, nome inválido, só metadados | todos | — | não comparado | |
| S12 Armazenamento `/settings/storage` | vazio, teste falhou, sem Object Lock, InUse | todos | — | não comparado | |
| S13 Banco `…/databases/:id` | vazio, StorageRequired, preview sem backup, storage inacessível | StorageRequired; vazio (`env-databases.test.tsx`); preview sem backup (`states-more.test.tsx`); storage inacessível na página e no drawer (`states-closed.test.tsx`, "S13 storage unreachable") | — | não comparado | Sem quadro S13 (C-16). Preview sem backup vem de `Environment.kind` (`env.list`) com `storageId` nulo. Storage inacessível vem do último teste do storage: um `storage.validate` que falha agora grava `status: failed` (antes só `lastTested`), e `database.list` traz `backupStorage { name, reachable, lastTested }` (`apps/api/src/databases/backup-storage.ts`, teste `apps/api/test/storage-unreachable.test.ts`). O alerta de backup lê o mesmo fato. Limite: a causa exata da falha do teste não é gravada (sem coluna); a tela mostra o storage, a hora do teste e a correção. |
| S14 Restauração `…/restore` | awaiting confirmation, retomando, OutsideRetention | todos | — | não comparado | |
| S15 Servidores `/servers` | vazio, token uma vez, estados, sem contato 60 s | todos | — | não comparado | |
| S16 Servidor `/servers/:id` | drain bloqueado (aba Serviços e chamada na visão geral), desvio, descomissionar, sem contato 60 s | todos | — | não comparado | Visão geral e Serviços com a prévia de drenagem (`vm.services`, `movable`/`moveBlock`, decisão T047-1). Faltam na tela (sem fonte no contrato): capacidade e valor atual dos gráficos, tempo ligado, aviso de disco cheio, IP, região, pool (aba "Connection details"), versões (`Vm.versions`, A-2), mínimo de réplicas por serviço (G-28). Abas Patches (S22, fase 2) e Activity não montadas. "Não responde" vem de `lastSeenAt` gravado pelo link do agente (G-3). |
| S17 Membros `/settings/members` | LastOwner, pessoa não encontrada, papel inválido | todos | — | não comparado | |
| S18 Tokens `/settings/tokens` | vazio, exibido uma vez, ExpiryRequired, inativo | todos | — | não comparado | Revogar está implementado (`apiToken.revoke`, T048). |
| Dashboard `/` | sem projetos, sem deploys, falha | todos | — | não comparado | |
| Activity `/activity` | negação marcada, vazio, sem resultado do filtro | negação; vazio, sem resultado (`states-more.test.tsx`) | — | não comparado | Exportação (FR-060): Exportando, pronta com a contagem, erro com causa e correção (`activity-export.test.tsx`). O export leva só ação e período, como `audit.export` aceita. |
| Novo projeto `/projects/new` | ImageNotDigest, pendência bloqueia Deploy, deploy falho | ImageNotDigest, pendência, deploy falho (`states-more.test.tsx`) | — | não comparado | |
| Drawer do serviço | aba com pendência, campo inválido | pendência, campo inválido | — | não comparado | |
| Drawer do banco | preview sem backup, serviço sem acesso | ambos (`states-more.test.tsx`) | — | não comparado | Serviço sem acesso: fora de `consumers`, a caixa da aba Connect fica desmarcada. |
| Drawer de deploy | em execução, falha | em execução (botão desabilitado), falha (`S07 failed deploy`) | — | não comparado | |
| Configurações geral `/settings` | nome, notificações, versão | — | não listado em T052 | não comparado | |

## Acessibilidade (T053, axe, WCAG 2.2 AA)

- Nenhuma violação **crítica** em nenhuma das 17 rotas, nos dois temas (gate do SC-006: 34 de 34 passam).
- Violações **sérias** (todas `color-contrast`), por rota, registradas e não bloqueantes pelo SC-006:
  - Tema claro: 17 rotas, de 1 a 42 nós com contraste insuficiente (mais em "Conta e segurança", 42 nós; "Configurações", 8 nós).
  - Tema escuro: 8 rotas (Projetos, Serviço, Domínios, Segredos, Servidores, Armazenamento, Membros, Tokens), 1 a 2 nós cada.
  - Os tokens de cor vêm do quadro Doop (DESIGN.md: o tema claro "não foi revisado tela a tela"). Corrigir é ajuste de token, não de tela: fica para o dono do design system.

## Achados de fidelidade e de estado (para o dono da tela)

1. **Logs: janela do agente (G-6, resolvido).** O agente segue o stdout de cada réplica e envia a janela (`logs-push.ts`); `logs.query` e `logs.tail` leem essa janela.
2. **Estilo bloqueado pela CSP (resolvido, G-1).** A trava de rolagem agora vem de `app.css` (`body[data-scroll-locked]`). A CSP não mudou. A biblioteca ainda tenta injetar a `<style>`, e o navegador registra a recusa no console; a trava não depende dela.
3. **Projetos sem resumo.** O quadro S04 tem quatro blocos de resumo e um campo de filtro; a tela não tem.
4. **Serviço sem linha Address** (ver S07).

## Decisões desta rodada

- Testes de estado e e2e não mudam asserções existentes. Os testes de sessão (`session-guard.test.ts`) e de vínculo de organização (`active-org.test.ts`) são novos.
- Fidelidade: uma comparação por tela, sem reescrever o quadro (somente leitura).

## Pendências

- T054: comparar as 26 telas restantes com o quadro, usando as capturas de `specs/002-web/screenshots/e2e-*.png`. Falta: quadros de S01, S02, S03, S05, S06, S08, S10 a S18 e os drawers. `craft-critique` não foi rodado. Motivo: tempo desta rodada; a fidelidade foi checada só nas três telas acima.
- Estados abertos: ver a coluna "Aberto" e a linha T052 em `tasks.md`.

## Run T047 and T052 (2026-11-28, agente de web)

- **S16 Servidor.** Drain bloqueado foi fechado: `apps/web/test/server-detail.test.tsx` cobre o aviso na visão geral, o botão "Try again", a aba Serviços marcada e os grupos "Blocks the move" e "Can move" (`@002-web @FR-033`). O campo de filtro de serviços tem teste próprio.
- **Índice de cobertura (SC-002).** `apps/web/test/states-coverage.test.tsx` lista cada estado que `screens.md` §3.2 e esta tabela dão a cada tela. Cada linha aponta para o título de um teste existente (`states.test.tsx`, `states-screens.test.tsx`, `server-detail.test.tsx`) ou traz o motivo aberto. O teste falha se o título mapeado sumir. Não prova a mensagem de cada estado: isso é do teste apontado.
- **Sem tela em branco.** Para o servidor, o teste renderiza carregando, não encontrado, leitura recusada, serviços carregando e serviços vazios, e exige texto visível em cada um. Para as outras telas, a garantia depende dos testes apontados pelo índice.
- **Estados abertos (nenhum fechado fora do S16).** Os motivos estão em cada linha `open` do índice e no T052 de `tasks.md`. As telas são de outros arquivos fora da posse desta execução (features de ambientes, banco, novo projeto, atividade e dispositivo); os seams estão listados lá.


## Atualização 29/11/2026 (revisão do web)

- Editar porta, réplicas, exposição e health check no drawer do serviço grava os valores (`service.update`), que valem no próximo deploy; antes respondia NotImplemented.
- Membros: `member.set` implementado (regra em `apps/api/src/members/rules.ts`), e a tela escolhe organização ou projeto (FR-029).
- Bancos: a tela do ambiente lista os bancos com link para a página de cada um e cria um banco (FR-027).
- Variáveis: adicionar e apagar secrets do serviço (FR-025).
- Deploy falho: a visão geral mostra a release que segue no ar e as últimas linhas de log da release que falhou (FR-059).
- Deploy por digest sem repositório é recusado no campo (bug `deploy-digest-without-repository`); o e2e de deploy passa.
- Settings · General (FR-061): base domain, fuso e notificações ficam fora da fase 1 (a spec permite); a tela segue mostrando "Not set". Decisão registrada aqui.
- Pendentes: detalhe do servidor (T047: capacidade, tempo ligado, versões, IP, região), resize de banco (D-DB1), cobertura de estados (T052), fidelidade ao design (T054).

## Atualização 29/11/2026 (T052, estados abertos)

- Fechados com teste novo em `apps/web/test/states-more.test.tsx`: S02 2FA ausente (a rota `/device` manda para Account > Security), S05 nome repetido (o `Conflict` de `env.create` aparece no campo com causa e correção), S08 vazio, S09 vazio de métricas, S13 preview sem backup, drawer do banco (preview sem backup e serviço sem acesso).
- Implementado: preview sem backup. A página e o drawer do banco recebem `preview` a partir de `Environment.kind`; com `storageId` nulo, a página diz "No backups in a preview environment" e a aba Backups explica que não há backup, em vez do aviso de storage ausente.
- Linhas desatualizadas corrigidas: Activity vazio e sem resultado, novo projeto com deploy falho e falha no drawer de deploy já tinham teste.
- Seguem abertos, sem fonte de dados: S02 sem acesso à organização; S13 storage inacessível. S09 reconectando passou a ter teste de tela (2026-11-29, `logs-empty.test.tsx`).
- Fechados depois (2026-11-29, `apps/web/test/states-closed.test.tsx`): S02 sem acesso à organização (verificação traz `organizationAccess`, aprovação recusada no servidor) e S13 storage inacessível (página e drawer, a partir de `DatabaseSummary.backupStorage`). Nenhum estado de T052 segue aberto.

## Fechamento 29/11/2026 (spec `specs/web-closing`, T052 e T054)

- **Fidelidade:** comparadas com o frame, a partir das capturas `e2e-{dark,light}-*.png` de `apps/web/test/e2e/captures.spec.ts`: S01, S02 (estado sem código), Dashboard, Novo projeto passos 2 e 3, S06 New service, S05 Deploy, drawer do serviço, diálogo de deploy, deploy falho, S08 com dados, S12 com bucket, S13 (sem frame), S14, drawer do banco, S18 com dados. Detalhe e o que sobra em `fidelity.md`. Sem captura com dados: S15 lista e S16 (só um agente cria um servidor; o painel do e2e não serve as rotas de agente).
- **Estados novos com teste:** S06 New service (erros de campo, `SlugTaken` no nome, viewer desabilitado, EmptyState com a ação), S05 Deploy (serviço escolhido, sem serviço, viewer), S08 meta com hora e autor, S09 legenda por réplica (`apps/web/test/web-closing.test.tsx`); API: autor e hora da release (`apps/api/test/release-author.test.ts`), frases completas no metrics store e nos defeitos (FR-008), contagem de alertas (`dashboard-alerts.test.ts`).
- **Bugs:** `dashboard-alerts-count` (tile Alerts contava serviço sem release), `storage-refusal-hidden` (recusa com campo fora do formulário não aparecia).
- **Contrato:** `Release.createdAt`, `Release.author` (opcionais). Migração `20261129230000_release_author` (coluna `release.created_by`).
