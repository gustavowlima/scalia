# Fidelidade ao design · 002-web (T054)

Data: 2026-11-29 · Fonte: canvas Doop `tAq7hTzYlC` (frames de spec.md §Interfaces, lidos com `get_frame_screenshot`, só leitura) contra as capturas `specs/002-web/screenshots/e2e-*.png` (1200×800, claro e escuro).

Tudo aqui é **sugestão**. Nenhum código foi alterado. Os frames são escuros. A comparação usa a captura escura, e a clara só quando ela mostra outro estado. Em cada tela, a lista vai da diferença mais visível para a menos visível. Diferenças que dependem de dado ausente no contrato (já registradas em `coverage.md`) aparecem marcadas com "(dado)", para separar o que é ajuste de tela do que precisa de backend.

## Resumo

- **Comparadas (19):** S03, S04, S05 (lista e Project · Overview), S06, S07, S08, S09 logs, S09 métricas, S10, S11, S12, S15, S17, S18, Settings · General, Activity, Novo projeto passo 1, Deploy (S07 sem release e concluído).
- **Sem captura (há frame):** S01 `fNIw4o2y8E`/`BBxouYU6Yn`, S02 `wO8evkPsg9`/`l8AkXtfuOC`, S14 `DAatSGmFqG`, S16 `_iGzI9Ho-S`/`RNa8cYeYcG`/`9MrOHcyenO`, Dashboard `9xI28jo4cm`, Novo projeto passos 2 e 3 (`Qvn4Z-Aqvh`, `NFmEAAoTrP`, `WCBu52Sjth`), drawer do serviço (`F9fFGuOcQr`…), drawer do banco (`cA89TYJmXY`…), drawer de deploy `46jL4UPz6C` e deploy falho `qeQzqb1auM`.
- **Sem frame:** S13 (o id `wONGdO0nMi` não existe no canvas, C-16). Também não há captura.
- **Captura inútil para comparar:** S18 no tema escuro foi tirada em "Loading tokens…". O tema claro mostra o estado vazio, que o frame não tem. S15 só tem o estado vazio, que o frame também não tem.

### As 5 diferenças mais visíveis no conjunto

1. **Falta o menu lateral de Configurações (SettingsNav) em General, Backup destination e Account and security.** Members e Tokens mostram um menu, mas é outro: sem ícones, 180 px em vez de 200, itens "Storage, Members, Tokens, Security" em vez de "General, Members, API tokens, … Backup destination, Account and security". **Sugestão:** um só `SettingsNav` com os itens, a ordem e os ícones do frame, montado no layout de `/settings/*`, para que todas as subpáginas o tenham. Itens sem tela na fase 1 (Approvals, Registries, Integrations) podem ficar ocultos ou marcados "soon", como Monitors.
2. **A barra de abas do serviço some fora de Overview e Releases.** Logs, Métricas e Domínios não mostram as abas Overview / Releases / Logs and metrics / Domains. Domains nem existe como aba. Os botões "Edit settings" e "Deploy image" do cabeçalho também somem em Releases, Logs, Métricas e Domínios. **Sugestão:** levar as abas e as ações do cabeçalho para o layout da rota do serviço (`/p/$p/e/$e/s/$s/*`) e acrescentar a aba Domains. Edge e Scale ficam de fora na fase 1. Logs/Metrics vira um segmentado dentro da aba "Logs and metrics".
3. **Logs: o estado vazio "No log lines" aparece junto com as linhas** (captura `e2e-logs-load-flood.png`: o aviso de linhas descartadas e o fluxo de linhas estão visíveis e o vazio continua em cima). No vazio puro, o EmptyState fica fora do painel de log, sobre um painel vazio de 320 px. **Sugestão:** o EmptyState vai dentro do painel e só aparece com zero linhas. Isto parece defeito de estado, e não só visual: vale abrir `speckit.bug.assess`.
4. **Abas mais baixas e conteúdo colado nelas, em todas as telas com abas** (S05, S07, S08, S09). Na captura a barra tem cerca de 28 px de altura, e o primeiro rótulo de seção começa uns 20 px abaixo dela. No frame são cerca de 33 px de barra e 37 px de folga (a barra vai de y 75 a 108 e o rótulo está em y 145). Os rótulos de seção também perdem o recuo de 4 px (x 372 contra 376). **Sugestão:** ajustar a altura do `Tabs` (padding vertical do item) e o espaçamento entre a barra e a primeira seção no componente de página. É uma correção só, e vale para todas as telas.
5. **O rótulo de estado não leva a cor do tom.** "Healthy", "Live", "On" e "Deploying" aparecem em cinza, com só o ponto colorido. Nos frames S05, S06, S07, S10, S15 e S03, o texto leva a cor do tom (verde, azul, vermelho, laranja). **Sugestão:** no componente `Status`, o texto usa a cor do tom, como no frame. Atenção ao contraste no tema claro (ver T053).

Outros padrões que se repetem: o **botão primário aparece duplicado** no cabeçalho e no estado vazio (S11, S15). Os **botões de linha** são preenchidos ("Replace", "Sign out", "New codes") onde o frame usa ghost. Há **ícone "+"** nos botões primários do cabeçalho em S15, S17 e S18, e o frame não tem (só S04 tem).

## Por tela

### S03 Conta e segurança · `20G5Q_qH6H` · capturas `e2e-*-account-security.png`

1. Falta o SettingsNav (ver resumo 1). O conteúdo ocupa a coluna central de 712 px, quando deveria ficar à direita do menu. **Sugestão:** o mesmo layout de Settings.
2. Sessões mostram o user agent cru e truncado ("Mozilla/5.0 (Windows NT 10.0; …"). A primeira linha não tem título. **Sugestão:** um título curto "Navegador em SO" (ex.: "Chrome on Windows"), com local e "active 12 min ago" na segunda linha. Se o servidor não mandar o nome, derivar do user agent no cliente. (dado parcial)
3. A sessão atual mostra "Sign out" em vez do chip "Current". **Sugestão:** o chip neutro "Current" na sessão atual, sem ação. Verificar também se a marcação de sessão atual chega à tela, porque `coverage.md` diz que está coberta.
4. A lista de sessões não tem limite (20 linhas, rola para fora da tela). **Sugestão:** mostrar as N mais recentes e um "Show all", ou agrupar as sessões do e2e. O frame mostra 3.
5. A hierarquia de "You" está invertida. Na captura, o rótulo (Name, Email) é branco em peso médio e o valor é cinza e pequeno. No frame, o rótulo é cinza e o valor é branco, as linhas têm 44 px (56 na captura), e há uma linha "Signs in with". **Sugestão:** usar a linha chave-valor do S07 (rótulo muted, valor em texto normal).
6. "Replace", "New codes" e "Sign out" são botões preenchidos, e no frame são ghost. "On" aparece em cinza, e no frame é verde.
7. As datas aparecem como "Signed in 11/29/2026", e o frame usa tempo relativo ("active 2 days ago"). **Sugestão:** tempo relativo, com a data absoluta no tooltip.

### S04 Projetos · `rbThO1EwAd` · `e2e-*-projects.png`

(Já comparada em coverage.md. Confirmado.)
1. Faltam os quatro StatTiles (Services, Healthy, Deploying, Failing). **Sugestão:** a faixa de 4 tiles acima da lista. (dado: contagens agregadas)
2. Falta o campo "Filter" com atalho "/", à direita de "Needs attention first". **Sugestão:** um SearchField que filtra pelo nome no cliente.
3. A linha do projeto tem o mesmo desenho do frame. "Nothing running" está correto.
4. "Monitors · soon" na navegação não está no frame. Fica como está: é a decisão de FR-034 / C-07.

### S05 Ambientes e Project · Overview · `UBly-SXe-X`, `voQ3RaajeS` · `e2e-*-project.png`

1. A aba Overview mostra só a lista de ambientes. O frame traz 4 StatTiles (Requests, Unique IPs, Response time, Errors), o gráfico Traffic e o bloco "Source and automatic deploys". **Sugestão:** se não houver dados na fase 1, mostrar o card de ambientes e um EmptyState para o tráfego, ou registrar em Conflicts que a visão geral da fase 1 é só a lista. (dado)
2. As abas do projeto são só "Overview, Environments". O frame tem também Secrets, Members e Settings, e Secrets existe como rota (S11), mas sem aba. **Sugestão:** acrescentar a aba Secrets, e Members se a rota de projeto existir.
3. O canto superior direito mostra um chip "production", que não é ação. O frame mostra o segmentado de ambientes mais o botão "Deploy" (Overview) ou "New environment" (Environments). **Sugestão:** o segmentado de ambiente e a ação primária da aba.
4. As linhas de ambiente não têm o avatar de inicial ("P", "S"), e a meta é "1 service · standard". O frame traz serviços, banco, domínio e auto deploy. **Sugestão:** pôr o avatar. A meta segue o que o contrato tiver.
5. "Manage" é um link azul (no claro também). No frame é texto branco em peso médio. **Sugestão:** usar o tom de botão ghost ou link neutro.
6. Abas e espaçamento: ver resumo 4.

### S06 Serviços do ambiente · `EPtAtaYZsd` · `e2e-*-environment.png`

1. O layout ocupa a largura toda, com serviços e bancos empilhados. O frame usa a coluna central de 712 px e as abas Services / Databases / Volumes / Settings. **Sugestão:** a coluna central e as abas (Volumes fica de fora na fase 1), com Databases em aba própria.
2. Cabeçalho: chip "production" em vez do primário "New service". **Sugestão:** "New service" como ação primária, e "New database" na aba Databases.
3. O status "Healthy" aparece em cinza (ver resumo 5).
4. As iniciais do avatar ("WE" para "web") seguem a regra de duas letras. Está ok.

### S07 Serviço · `b_fFtJRYne` · `e2e-*-service.png`, `e2e-deploy-01-service.png`, `e2e-deploy-02-done.png`

(Já comparada em coverage.md. Confirmado e detalhado.)
1. As abas param em "Logs and metrics": faltam Domains (fase 1), Edge e Scale. **Sugestão:** acrescentar Domains (resumo 2).
2. Faltam as linhas "Address" e "Replicas", que o frame de deploy `46jL4UPz6C` também mostra. **Sugestão:** Address com o subdomínio automático, que o S10 deveria listar, e Replicas a partir de `service.replicas`. (dado parcial)
3. Espaço entre as abas e o rótulo "Service": cerca de 20 px, contra 37 no frame (resumo 4).
4. "Live" aparece em cinza. No frame, "Converging" é azul (resumo 5).
5. A imagem aparece só como `sha256:aaaa…` em mono. O frame mostra `checkout-api@sha256:9f2c…a2b4c`. **Sugestão:** mostrar o repositório antes do digest.
6. O estado "No release yet" (deploy-01) não tem frame. Está coerente com o EmptyState do sistema.

### S08 Releases · `f66DDNgxkW` · `e2e-*-releases.png`

1. O cabeçalho perde "Edit settings" e "Deploy image" (resumo 2).
2. "Serving" é texto solto. No frame é um chip neutro. "Roll back" e "Failed" ficam como chips à direita. **Sugestão:** usar o `Chip` em "Serving".
3. A meta da release é só o digest em mono. O frame mostra `sha256:9f2c41e8 · today 14:02 · Gustavo Lima` em sans. **Sugestão:** digest curto, data relativa e autor, em sans.
4. O texto de introdução fica colado nas abas (resumo 4).
5. O número da release no avatar está em peso regular. No frame é semibold, em 11 px.

### S09 Logs · `heq5DawJqO` · `e2e-*-logs.png`, `e2e-logs-load-flood.png`

1. Estado vazio duplicado ou sobreposto às linhas (resumo 3).
2. Sem as abas do serviço e sem as ações do cabeçalho (resumo 2).
3. A busca fica numa linha própria, à esquerda, sem ícone e sem o atalho "/". No frame, Logs/Metrics, a busca e os filtros dividem uma linha, com a busca encostada nos filtros. **Sugestão:** uma barra só: segmentado à esquerda, depois SearchField (com ícone e "/") e os dois Selects à direita.
4. Falta o rodapé "Live only: Scalia keeps no log history. Older lines are dropped above 1,000 lines per second." **Sugestão:** o texto muted abaixo do painel.
5. As linhas de log têm 20 px de altura, contra cerca de 25 px no frame. No claro, o painel de log é mais escuro que o card (#e5e5ea), e no frame o painel tem o fundo do card. **Sugestão:** line-height de 25 px e o fundo do card no painel.
6. A réplica aparece como "r1 · -1" no flood. Parece valor de fallback, e o frame usa "r42 · 02". **Sugestão:** conferir o rótulo da réplica (possível defeito de dado no harness).

### S09 Métricas · `ZBI7jhSkUT` · `e2e-*-metrics.png`

1. O erro de cada gráfico é o texto cru do servidor dentro de um Callout danger grande, e causa e correção vêm sem pontuação entre elas ("…to the panel Run VictoriaMetrics…"). **Sugestão:** um único Callout de página quando a causa é a mesma (sem store de métricas), com causa e correção em frases separadas. Os cards ficam com um placeholder do gráfico.
2. O segmentado de período tem altura diferente do segmentado Logs/Metrics (32 e 26 px). No frame os dois têm a mesma altura. **Sugestão:** um tamanho só para o `Segmented`.
3. Períodos: a tela tem "1 h, 24 h, 7 days, 30 days" e o frame "24 h, 7 days, 30 days". Fica pendente de C-08.
4. O frame tem 4 cards (CPU per replica, Memory per replica, RPS, p95) e a legenda de réplicas embaixo. "Kept for 30 days" fica à direita. **Sugestão:** a legenda e a nota à direita, e o p95 conforme C-08.
5. Sem abas do serviço nem ações do cabeçalho (resumo 2).

### S10 Domínios · `0lD-cnfdC6` · `e2e-*-domains.png`

1. O estado "só subdomínio" não aparece: a tela diz "Domains · 0 / No domains yet". O frame lista sempre o subdomínio automático ("checkout-api.btb.dev · Automatic subdomain · always on · Active"). **Sugestão:** a primeira linha é sempre o subdomínio automático, e o EmptyState vira uma linha de ajuda abaixo dela. (dado: o subdomínio vem do base domain)
2. "Add domain" fica dentro do conteúdo. No frame fica no cabeçalho da página. **Sugestão:** mover para o cabeçalho.
3. Sem as abas do serviço (resumo 2). A aba Domains do frame tem um ponto de pendência quando um domínio espera TXT.

### S11 Segredos · `xeCif_oXRw` · `e2e-*-secrets.png`

1. Sem abas do projeto. O frame mostra Secrets selecionada (ver S05, item 2).
2. "New secret" aparece duas vezes, no cabeçalho e no EmptyState, as duas primárias. **Sugestão:** no vazio, manter só um primário (o do EmptyState) ou passar o do cabeçalho para secundário.
3. Há uma linha divisória sob "Project · 0", que não existe no frame. O texto de introdução começa em y 84, e no frame em y 145, depois das abas. **Sugestão:** tirar o divisor e alinhar ao espaçamento do frame.
4. Falta o grupo "Organization · shared with every project". **Sugestão:** o segundo grupo, quando houver segredos da organização. (dado)

### S12 Armazenamento · `pXPNroGiXb` · `e2e-*-settings-storage.png`

1. Falta o SettingsNav (resumo 1).
2. O estado mostrado é o vazio, e o frame mostra "teste falhou". Não dá para comparar a lista, os passos do teste nem o Callout de Object Lock. **Sugestão:** acrescentar ao e2e uma captura com um bucket.
3. O texto de introdução e o EmptyState seguem o padrão. Ok.

### S15 Servidores · `t0ENjf1uvs` · `e2e-*-servers.png`

1. Só há captura do vazio, e o frame é a lista (cabeçalho de tabela, CPU com Meter, estados). **Sugestão:** captura com ao menos uma VM para comparar.
2. "Add server" aparece duas vezes, no cabeçalho e no EmptyState, com ícone "+" que o frame não tem.
3. Faltam o segmentado Servers / Pools / Patches (Pools e Patches são da fase 2) e o filtro "Filter servers". O resumo "6 servers · 4 online …" só faz sentido com dados.

### S17 Membros · `zvQC87tn6u` · `e2e-*-settings-members.png`

1. O membro aparece como UUID em mono (`539471ff-…`) e "you", sem nome, e-mail nem avatar. **Sugestão:** nome e e-mail na linha, mais o avatar de iniciais. Se o contrato não trouxer nome e e-mail, registrar. (dado)
2. O SettingsNav é diferente do frame (resumo 1).
3. "Remove" é texto vermelho em toda linha. O frame não tem Remove na linha. **Sugestão:** ação destrutiva num menu de linha ou no Select de papel, ou em ghost neutro, deixando o vermelho para a confirmação.
4. Falta a busca "Find by name or email". No lugar dela há um Select "Organization" (escolher organização ou projeto, FR-029), que não está no frame. **Sugestão:** manter o Select (é requisito), com a busca ao lado.
5. "Add member" tem ícone "+" (o frame não tem).

### S18 Tokens · `GJo0-CUOoh` · `e2e-*-settings-tokens.png`

1. A captura escura foi tirada em carregamento ("Loading tokens…"). **Sugestão:** o e2e espera a lista antes de capturar. O carregamento como texto solto, sem skeleton, também destoa das demais telas.
2. O estado vazio (claro) é uma linha com ponto ("No API tokens yet…") e depois "Active · 0" e "Inactive · 0" sem lista. **Sugestão:** o EmptyState do sistema (ícone, título, texto e ação), sem os grupos vazios.
3. SettingsNav diferente do frame (resumo 1). Ícone "+" em "New token".
4. O estado "exibido uma vez" (bloco mono com o token) e as linhas com Revoke/Revoked/Expired não aparecem em nenhuma captura.

### Settings · General · `Hr8iJ__xT7` · `e2e-*-settings.png`

1. Falta o SettingsNav (resumo 1).
2. As linhas usam chave-valor ("Name ……… E2E e0b3cdd6"). O frame usa SettingRow: título, descrição de uma linha ("Shown in the menu and in emails.") e o valor como chip à direita. **Sugestão:** usar `SettingRow` com descrição, e o valor em chip.
3. "Not set" em Base domain, Time zone e E-mail notifications, mais um Callout info. O frame mostra os valores e os toggles de notificação. É decisão registrada (FR-061, fase 1). **Sugestão visual:** mostrar "Not set" em muted, não em texto pleno.
4. "Check now" fica fora do card, embaixo. No frame fica dentro da linha "Version 0.4.1 · You are on the latest version". **Sugestão:** a ação dentro da linha, com o estado da versão na descrição.

### Activity · `2I_6s9xt-y` · `e2e-*-activity.png`

1. Faltam os 4 StatTiles (Events, Deploys, Denied, Secret reveals). (dado)
2. "Export" fica junto dos filtros, com uma frase longa ao lado. No frame é um botão secundário no cabeçalho. **Sugestão:** levar o Export para o cabeçalho, com a explicação num tooltip ou no diálogo de exportação.
3. Cinco filtros (Everyone, All actions, Any resource, Any result, Last 7 days) contra três no frame. Fica pendente de C-02.
4. Com os filtros padrão, a tela mostra "Nothing matches these filters / Show all time". Com filtros no padrão, o estado esperado é o "vazio" (sem eventos), não o "sem resultado do filtro". O e2e também já gerou eventos (login, deploy) que deveriam aparecer em "Last 7 days". **Sugestão:** conferir a consulta e a escolha do estado. Possível defeito, para `speckit.bug.assess`.

### Novo projeto · passo 1 Source · `2_J8pl16xB` · `e2e-*-new-project.png`

1. A coluna é mais estreita e deslocada (x 464, cerca de 528 px), e no frame é x 368 com cerca de 720 px. **Sugestão:** a mesma largura do frame.
2. O campo Image fica solto. No frame fica dentro de um card com "Registry" (Select do registro e confiança) e a nota "Only images signed by your CI key…". **Sugestão:** o card com o Select de registro, se houver mais de um registro. Senão, só o card. (dado parcial)
3. Um só SourceTile, com 258 px. O frame tem 4 tiles de cerca de 172 px (GitHub, Template e Compose ficam fora da fase 1). **Sugestão:** manter o tile com a largura da grade de 4 colunas, para não parecer um card avulso. O ícone Docker no tile selecionado vai em azul sobre fundo tingido, como no frame.
4. O subtítulo é longo e quebra em 2 linhas ("Phase one deploys a Docker image by digest…"). O frame usa uma linha. **Sugestão:** encurtar e levar o detalhe do digest para o hint do campo.
5. O hint do campo repete o placeholder. Bastaria um dos dois.

## Fora da comparação

(Atualizado no fechamento: as telas abaixo foram capturadas e comparadas, salvo S13, S15 com dados e S16. Ver "Fechamento em 2026-11-29".)

- **S01, S02, S14, S16, Dashboard, Novo projeto 2 e 3, drawers (serviço, banco, deploy, deploy falho):** há frame, mas não há captura. Para fechar o T054 é preciso acrescentar essas rotas ao e2e de capturas (`a11y.spec.ts` ou um spec de capturas). Os drawers precisam de um passo que os abra.
- **S13:** não tem frame (C-16) nem captura.

## Aplicado em 2026-11-29

Cada ajuste foi feito no lugar onde a peça é definida, não tela por tela.

- **Resumo 1, SettingsNav.** Um só `SettingsShell` (`features/settings/settings-nav.tsx`) com o menu do frame: General, Members, API tokens, Backup destination, Account and security, com ícones, 200 px e 28 px até o conteúdo, no painel largo. General, Backup destination, Account and security, Members e Tokens usam o mesmo shell. Approvals, Registries e Integrations ficam ocultos até terem tela.
- **Resumo 2, abas e ações do serviço.** Um `ServiceShell` (`features/services/service-shell.tsx`) com as abas Overview, Releases, Logs and metrics e Domains (nova), os botões "Edit settings" e "Deploy image", o diálogo de deploy e o drawer. Overview, Releases, Logs, Métricas e Domínios usam o shell. Em Logs, o segmentado Logs/Metrics divide a linha com a busca e os filtros.
- **Resumo 4, abas e espaçamento.** As abas de rota (`NavTabs`, em `components/ui/tabs.tsx`) usam o mesmo desenho do `Tabs`: abas de 28 px num trilho de 3 px (34 px), com 6 px abaixo. O `GroupLabel` tem altura mínima de 24 px. Os rótulos "Service" (S07) passam a ser `GroupLabel`, com o recuo de 4 px. As abas do projeto (S05) usam o mesmo componente.
- **Resumo 5, cor do estado.** O `Status` pinta o texto com a cor do tom também em `success` (verde), como o componente Status do frame. Isso contraria a regra de DESIGN.md ("green only on a status dot"), que precisa ser revista. No tema claro, `#248a3d` sobre a superfície ficava perto de 4,2:1 (T053); o verde do tema claro passou a `#1f7d36` (4,98:1 sobre `#fafafc`, 4,65:1 sobre `#f2f2f7`), e DESIGN.md foi atualizado.
- **Repetidos.** S11 e S15: com a lista vazia, o primário fica só no EmptyState, e o cabeçalho não o repete. S17, S18 e S15: os botões do cabeçalho perdem o ícone "+". S03: "Replace", "New codes" e "Sign out" são ghost.
- **Itens que dependiam de dado.** Só um precisou de contrato; os outros saem de dados que a tela já carrega.
  - **S17 Membros.** `Member` ganhou `email` opcional (`packages/contracts/src/panel.ts`), e `member.list` o preenche com o nome. `member.list` só responde a quem tem papel no mesmo escopo, que já trabalha com essas pessoas ali, e quem é de fora recebe NotFound (teste em `apps/api/test/web-fields.test.ts`). A linha mostra o avatar de iniciais, o nome e, na segunda linha, o e-mail (com "you" na própria linha). O id só aparece quando o nome falta. Para deixar `panel.ts` abaixo de 1000 linhas, os erros específicos de procedimento foram para `panel-errors.ts`, reexportado por `index.ts`.
  - **Activity.** Os 4 StatTiles (Events, Deploys, Denied, Secret reveals) contam a trilha sem filtro, que a tela já lê até o fim (`useTrail` segue o cursor), dentro do período escolhido. Os outros filtros não mudam os números. Um deploy ou um reveal negado conta só como Denied. Enquanto a trilha carrega, os tiles mostram "…" em vez de um número parcial. Denied fica vermelho só acima de zero.
  - **S04 Projetos.** Os 4 StatTiles (Services, Healthy, Deploying, Failing) somam o `rollup` de cada projeto, com as mesmas regras das linhas. Esperam todas as visões gerais carregarem, e um projeto cuja visão falhou fica fora da soma.
  - **S10 Domínios.** O subdomínio automático é sempre a primeira linha. O painel só grava o subdomínio no primeiro deploy, quando há base domain e o serviço é público. Até lá, a linha "Automatic subdomain" diz "Not assigned yet", ou "Private" se o serviço não é exposto. O EmptyState virou uma linha de ajuda abaixo da lista, mostrada enquanto não há domínio próprio.
  - **S03 Conta e segurança.** Cada sessão tem um título "Navegador em SO" (ex.: "Chrome on Windows"), tirado do user agent no cliente com algumas regex, sem dependência nova (`features/account/user-agent.ts`). O user agent completo fica no tooltip. A sessão atual leva o chip neutro "Current" (`Badge`) e não tem "Sign out".
  - **S07 Visão geral.** A linha "Replicas" mostra as réplicas pedidas pelo serviço (`service.replicas`). Contar réplicas saudáveis precisaria de estado ao vivo, que o contrato não tem.

- **Segunda leva (telas fora de Activity, Members, Domains, lista de projetos, Account security e visão geral do serviço).**
  - S07 sem release: o `ServiceShell` não mostra "Deploy image" no cabeçalho da aba Overview enquanto não há release nem deploy em curso; o primário fica só no EmptyState (mesma consulta `release.list` da aba, um pedido só). As outras abas mantêm o botão.
  - S08: "Serving" e "Failed" são `Badge` (chip neutro e chip danger), a meta da release é em sans, o número no avatar é semibold 11 px.
  - S09 logs: busca com ícone e atalho "/" (foca a busca fora de outro campo), rodapé com o texto do frame ("Live, plus the last hour on open: Scalia keeps no log history. Older lines are dropped above 1,000 lines per second."; a última hora ao abrir é real e ficou no texto), linhas de 25 px, painel com o fundo do card, réplica pelo índice no fim do id em dois dígitos ("r42 · 01" em vez de "r1 · -1"). O segmentado Logs/Metrics tem a caixa do `Segmented` (itens de 28 px), igual ao segmentado de período.
  - S09 métricas: quando todos os gráficos falham com o mesmo erro, um só Callout de página, e os cards guardam o lugar do gráfico. "Kept for 30 days" à direita.
  - S11: grupo vazio mostra só o rótulo (sem o divisor), e a tela tem as abas do projeto. S05: aba Secrets (rota existente, antes sem link), avatar de inicial nas linhas de ambiente, "Manage" em texto neutro.
  - S06: coluna central de 712 px com as abas Services e Databases (Volumes e Settings fora da fase 1).
  - S18: skeleton de linhas no carregamento e o EmptyState do sistema no vazio, com o primário só nele.
  - Settings General: linhas `SettingRow` com descrição, o nome em chip, "Not set" em muted, grupos Organization, Notifications e Panel, e "Check now" dentro da linha da versão.
  - Novo projeto: coluna de 720 px nos três passos, grade de 4 colunas para o tile, ícone do tile escolhido em azul sobre fundo tingido, subtítulo de uma linha e o detalhe do digest no hint do campo (o hint não repete o placeholder).
  - T052 S09 reconectando: `ReconnectingNotice` exportado de `live-lines.tsx` e testado em `logs-empty.test.tsx`.

## Fechamento em 2026-11-29 (spec `specs/web-closing`)

### Funções novas que os frames pediam

- **S06 New service** (`mjDSueiRFU`): página `/p/$project/e/$env/new-service` (`features/services/new-service.tsx`), com Identity, Runtime (porta, réplicas, health check, timeout) e Resource class (Small, Medium, Custom com CPU e memória). Erros de campo como no frame, antes do pedido; `SlugTaken` no nome. Usa `service.create`, sem procedimento novo. O ambiente (S06) tem "New service" no cabeçalho e, vazio, no EmptyState (só um primário). Tamanhos das classes vêm do domínio (500 m/512 MiB e 1000 m/1024 MiB), não dos números do frame (250 m/256 MiB e 500 m/512 MiB): conflito de valor a decidir no frame.
- **S05 Deploy** (`voQ3RaajeS`): botão no cabeçalho da visão geral, ao lado do segmentado de ambiente. Abre um diálogo: escolher o serviço do ambiente mostrado e a imagem por digest (`deploy.start`); ao aceitar, abre o serviço. Sem serviço, o diálogo leva a New service.

### Dados que faltavam no contrato

- **S08** `Release` ganhou `createdAt`, `author` e (na resposta) `repository`, aditivos. A hora vem do id UUIDv7 da release; o autor é a nova coluna `release.created_by` (migração `20261129230000_release_author`), gravada por `deploy.start`; `release.list` devolve o nome (`apps/api/src/rpc/release-view.ts`). Meta como no frame: `sha256:9f2c41e8 · today 14:02 · Gustavo Lima`; release falha mostra "health check failed, rolled back". Mais nova primeiro; número com borda. S07 mostra `checkout-api@sha256:…` (repositório antes do digest).
- **S09 métricas**: `MetricPoint.replica` já existia e a consulta de serviço já separava por réplica. CPU e memória desenham uma linha por réplica ("CPU per replica", "Memory per replica"), com a legenda "replica 01 …" abaixo dos cards, à esquerda de "Kept for 30 days".
- **Texto de erro do servidor**: as recusas do metrics store e o texto fixo de procedimento que morreu (`rpc/defects.ts`) são frases completas, então "causa correção" lê como duas frases.

### Ajustes visuais desta leva

- S04: campo Filter com atalho "/" (componente `SearchField`, extraído da busca de logs). S15: "Filter servers". S17: busca "Find by name or email"; "Remove" ghost neutro.
- S03: "You" com rótulo muted e valor em texto (KeyValue); sessões com "Signed in 2 days ago" (data exata no tooltip), atual primeiro, 3 visíveis e "Show all N".
- S10: "Add domain" no cabeçalho, no lugar das ações do serviço (como o frame).
- Activity: Export no cabeçalho; a explicação do que entra no export virou tooltip.
- S01: logo com as barras de fora em branco (estavam azuis por herdar `text-primary`).
- Dashboard: "All projects" em texto neutro; o tile Alerts e a lista agora concordam (bug `dashboard-alerts-count`).
- New project: passo 2 com rótulos de grupo e cards (como o frame); passo 3 concluído é uma confirmação centrada com o check, sem a lista de fases toda verde.
- Deploy (46jL4UPz6C): título "Deploy {serviço} to {ambiente}", Cancel e "Deploy image" na mesma linha. Deploy falho (qeQzqb1auM): rótulo "Last log lines of release N · started … by …" e as linhas num card, com hora por linha.
- Drawer do serviço: ícone Docker no cabeçalho, subtítulo "Docker image · projeto / ambiente", seção "Publish an image". Sem a faixa de 15 px à direita: a trava de rolagem reservava a calha da barra (`scrollbar-gutter`) e o drawer fixo deixava a página aparecer.
- Diálogos: altura máxima da janela com rolagem interna (o "Connect a bucket" cortava título e botão em 800 px).
- S12: estado da conexão "Tested" (verde) ou "Test failed" (vermelho), "Test" ghost, endpoint sem `https://`. Bug `storage-refusal-hidden` (recusa com campo `storage` não aparecia).
- S18: grupo "Inactive · 0" omitido quando vazio.

### Capturas novas (claro e escuro, `captures.spec.ts`)

`login`, `login-2fa`, `device`, `dashboard`, `new-project-configure`, `new-project-deploy`, `new-service`, `deploy-drawer`, `deploy-failed`, `service-drawer`, `releases-with-data`, `project-deploy`, `settings-storage` (com bucket), `database`, `database-drawer`, `restore`, `servers-token`, `servers`, `settings-tokens-created`, `settings-tokens` (com dados, depois de carregar). O harness e2e ganhou um bucket em memória, uma chave de dados e um digest que falha o health check (`apps/api/test/support/e2e-panel.ts`).

### Comparadas nesta leva (frame → resultado)

- S01 `fNIw4o2y8E`/`BBxouYU6Yn`: cartão, título e textos batem. Diferença aceita: e-mail e senha abaixo do SSO (L-1, SSO fora da fase 1).
- S02 `wO8evkPsg9`: a captura mostra o estado sem código (o e2e não tem CLI para gerar um). O estado com código tem teste de tela (`device-request.test.tsx`); comparar com captura pede um pedido de dispositivo real.
- Dashboard `9xI28jo4cm`: tiles, recentes, alertas e deploys batem em estrutura. Restam: ícone "+" em New project (componente compartilhado com S04, cujo frame tem o ícone), subtítulo do tile Servers.
- Novo projeto `Qvn4Z-Aqvh`/`WCBu52Sjth`: o frame é o fluxo de várias peças a partir do GitHub (fase 3). Aplicado o que vale para a imagem única; o resumo "Next" (DNS, convidar) e o card de serviços/banco ficam para quando houver mais de um serviço no fluxo.
- Drawer do serviço `F9fFGuOcQr`: a aba Source do frame é de repositório (fase 3); por digest, mantida.
- Deploy `46jL4UPz6C`: "From a commit", "Redeploy current", Rolling/All at once e migração são C-03/C-04; não entram.
- Deploy falho `qeQzqb1auM`: falta a lista de fases com duração e a causa do servidor no aviso (o contrato `Operation` não traz duração por fase; a causa vem pelo `operation.watch`, que a visão geral não guarda depois do fim). "Add secret" sugerido no cliente é C-06.
- S08 `f66DDNgxkW`: bate, exceto hora em 12 h no locale en-US (o frame usa 24 h).
- S12 `pXPNroGiXb`: bate a linha; faltam "used by N databases" na linha (está numa frase abaixo) e o painel do último teste só aparece depois de "Test".
- S13 sem frame (C-16). S14 `DAatSGmFqG` e drawer do banco `cA89TYJmXY`: pastas de outro agente (`features/databases`), só registro: o drawer tem só chave-valor (frame: nome editável, versão, tamanho em OptionCard, disco); o restore mostra "From None yet to None yet" quando não há backup (texto a trocar por um estado vazio); a página do banco usa o nome "PostgreSQL 18" como título, o frame usa o nome do banco.
- S15 `t0ENjf1uvs` e S16: sem servidor no e2e. Só um agente que se registra cria um servidor, e o painel do e2e não serve as rotas de agente. A lista com dados e o detalhe seguem sem captura.
- S18 `GJo0-CUOoh`: bate; o token criado aparece num diálogo, o frame o mostra no topo da página.

### craft-critique (autoverificação nas capturas novas)

Aplicado: rótulos duplicados no deploy falho viraram um; Cancel ao lado do primário no diálogo de deploy; lista de fases toda verde no fim do novo projeto trocada pela confirmação; "Test" de S12 sem peso de botão preenchido. Listado e não aplicado: ícone "+" de New project (peça compartilhada, passa pelo design system); tempo em 24 h (decisão de locale).

### O que falta

- **Fora de escopo nesta fase (não construir):** S05 gráficos de tráfego e "Source and automatic deploys"; S11 segredos da organização; Volumes e Settings do ambiente; fonte por commit, estratégias de rollout e migração no deploy (C-03, C-04); tudo o que spec.md põe numa fase posterior.
- (dado) Novo projeto: card de Registry. S09: série de requisições e p95 (o metrics store não tem série de requisições; o card "Requests per second" recusa com ValidationError, C-08). Deploy falho: a duração por fase passou a vir do painel (`operation.watch` traz `phaseTimes`, 2026-11-30).
- Restore sem ponto de recuperação não mostra mais "From None yet to None yet", e os horários dos pontos saem em 24 h (2026-11-30). Texto de erro: muitas causas do servidor ainda são frases em minúsculas sem ponto (ex.: `database.create` sem storage: "…has no storage connection Connect an S3 storage…"). A junção "causa correção" é fixada por teste (FR-010), então a correção é texto a texto no servidor; feito para métricas e defeitos, o resto fica listado.
- S12 (resolvido em 2026-11-30): o campo agora é "Path in the bucket", obrigatório, e a dica diz as quatro partes que o servidor exige (`org/project/env/resource`). A regra do servidor não mudou.
- Capturas sem dados possíveis no e2e: S15 lista e S16 (precisam de agente), S02 com código (precisa da CLI).

## Segunda revisão · 2026-12-01

Fonte: as capturas `e2e-dark-*.png` regeneradas hoje contra os mesmos frames. A maior parte dos achados de 29/11 está corrigida (SettingsNav, abas do serviço, cor do `Status`, botões ghost, "Current", StatTiles, Filter, linha de ambiente). Corrigido nesta revisão: data de expiração do token ("Feb 27, 2027"), ícone "+" fora do botão do Dashboard, "1 server" no singular, "Go to project" neutro, um aviso só para os três gráficos do servidor, Filter com 34 px, hora em 24 h, texto de abertura de Secrets com o recuo do frame, texto do subdomínio privado.

Ainda abertos, e por que não foram mexidos:
- **Deploy como drawer à direita** (frame `46jL4UPz6C`): hoje é um modal central. Troca de componente, com o foco e o teclado a refazer.
- **Capturas que faltam** para comparar: S02 com código, Activity com dados, S12 com teste falho, S17 LastOwner, S01 2FA com erro, S07 com deploy em andamento, S06 com erros de campo, Logs com linhas, Restore passo 3.
- **Dependem de dado ou decisão** (já em `coverage.md`): subtítulos dos StatTiles, linha "Signs in with", Registry no passo 1, CPU/serviços por servidor, fases e causa do deploy falho, aba Database do drawer editável, seletor de ambiente em segmentado no projeto, contagem do Domains com a linha automática.

### Terceira passada · 2026-12-02

Capturas novas dos estados que faltavam (código de CLI, código recusado, erros de campo, LastOwner, teste de bucket, aba Environments, Activity com eventos), nos dois temas, e revisão do tema claro. O painel do e2e passou a instalar o escoador de auditoria como o boot de produção, então a Activity tem eventos para mostrar.

Corrigido: tokens claros de `primary-faint`, `success-soft` e `danger-soft` (estavam no valor escuro), linhas do pedido de CLI com divisor e valor à direita, "New environment" sem "+", "Go to project" primário no projeto já no ar, Filter de Servidores com 280 px, "All projects" em cinza, Select de papel com 132 px, e o espaço entre abas e conteúdo em Releases, Secrets e Services.

Ficam abertos (também em `docs/debt.md` quando são defeito): Deploy como drawer, abas Backups, Connect e Recovery points do drawer do banco, aba Services do servidor e passo 3 do Restore sem captura, Activity com frases, estados que o harness não produz (teste de bucket falho, deploy em andamento, domínio pendente), colunas de CPU e IP em Servidores, "..." no cabeçalho dos drawers e o "soon" no Monitors (decisão FR-034).

### Aplicado depois da terceira passada · 2026-12-02

Deploy abre como drawer à direita (`46jL4UPz6C`), o token novo aparece num banner na página de API tokens (`GJo0-CUOoh`) em vez de um modal, as colunas de conteúdo crescem a partir de 1500 px, e a Overview do projeto mostra os totais de serviços e a lista dos serviços ao lado dos ambientes.

