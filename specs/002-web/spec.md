# Feature Specification: Painel web da Scalia (fase 1)

**Feature Branch**: `feat/foundation-mvp`

**Created**: 2026-11-27

**Status**: Approved

**Input**: Front web (SPA) da Scalia, recorte da fase 1: as 18 telas S01 a S18 de `specs/002-web/screens.md`, como segundo cliente do `PanelRpc`. Decisões D-1, D-2, D-4, D-5, D-6, D-7 e D-8 fechadas com o usuário em 2026-11-27. Atualizada no mesmo dia para seguir o protótipo do Doop.

## Decisões fechadas

- **D-1, fonte de design:** canvas Doop "Design System" (https://design.beyondthebytes.com.br/c/tAq7hTzYlC), com 26 componentes e temas claro e escuro. As telas são prototipadas nesse Doop a partir desses componentes antes do código.
- **D-2, entrada da web:** a web entra no MVP, na fase 1 (RF-60), com o RNF-07 completo. As lacunas de contrato que as telas da fase 1 precisam viram requisitos desta spec.
- **D-5, papéis:** ver FR-040 a FR-047. "dev+" da decisão corresponde a `deployer+` no RF-03.
- **D-4, escopo de segredos:** organização, projeto e serviço. Variáveis compartilhadas ficam no projeto; as do serviço ficam no serviço (FR-025).
- **D-6, ação sem permissão:** a ação aparece desabilitada, com o papel que falta (FR-016).
- **D-8, logs:** ao vivo mais uma consulta da última 1 h (FR-023).
- **Escopo do código:** o protótipo cobre as fases 1 a 4; o código desta spec entrega a fase 1 mais Dashboard, Activity e o detalhe de servidor. As outras telas do protótipo ficam como referência (Out of Scope).
- **Processo de design:** o fluxo do plugin craft (https://github.com/diego3g/craft) guia o trabalho de UI: `DESIGN.md` na raiz como brief, `craft-states` antes de cada tela e `craft-critique` antes de mostrar.
- **D-7, autenticação:** o painel é servido na mesma origem da API. A sessão é um cookie `HttpOnly` e `SameSite=Strict`. As mutações levam um cabeçalho anti-CSRF e passam pela checagem de `Origin`. Os streams usam um canal na mesma origem, e o handshake valida o cookie e o `Origin`. Nenhum token fica acessível ao JavaScript.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Entrar e publicar uma imagem pelo navegador (Priority: P1)

Uma pessoa com papel `deployer` entra com SSO e 2FA, abre o projeto, o ambiente e o serviço, e publica uma imagem por digest. Ela acompanha as fases da operação até a nova release receber tráfego.

**Why this priority**: É a jornada central do produto (Jornada 1 e US1 da spec 001). Sem ela, a web não substitui a CLI em nada.

**Independent Test**: Com um ambiente que já tem um serviço, entrar pelo navegador, publicar um digest válido e ver a operação chegar em `done`, com a release nova marcada como ativa.

**Acceptance Scenarios**:

1. **Given** uma pessoa sem sessão, **When** ela abre qualquer rota do painel, **Then** o painel a leva para `/login` e, depois de entrar, de volta à rota pedida.
2. **Given** uma pessoa com SSO válido e 2FA configurado, **When** ela informa o segundo fator, **Then** o painel mostra a lista de projetos em que ela tem papel.
3. **Given** um serviço com release N ativa, **When** um `deployer` publica um digest válido, **Then** a tela mostra cada fase (`pending`, `scaling_new`, `health_wait`, `shifting_traffic`, `done`) e só mostra "concluído" depois da convergência.
4. **Given** um digest com health check falho, **When** a operação falha, **Then** a tela mostra `rolling_back`, mantém a release N como ativa e exibe a causa e a correção vindas do servidor.
5. **Given** uma operação em andamento, **When** a pessoa recarrega a página, **Then** a tela retoma a mesma operação na fase atual, sem iniciar outra.
6. **Given** uma tag no lugar de um digest, **When** a pessoa publica, **Then** o campo mostra o erro `ImageNotDigest` com a correção.

---

### User Story 2 - Organizar projeto, ambiente e serviço (Priority: P1)

Um `admin` cria um projeto e seus ambientes. Um `deployer` cria serviços com porta, réplicas, health check e classe de recurso, edita a configuração e volta para uma release anterior.

**Why this priority**: Sem essa estrutura não há onde publicar. Junto com a US1, forma o MVP da web.

**Independent Test**: Criar projeto, ambiente e serviço pela web e ver os três nas listas; depois fazer rollback para uma release retida.

**Acceptance Scenarios**:

1. **Given** um `admin`, **When** ele cria um projeto com slug válido, **Then** o projeto aparece na lista com o papel dele.
2. **Given** um slug já usado, **When** o projeto é criado, **Then** o campo mostra `SlugTaken` com a correção.
3. **Given** um ambiente sem serviços, **When** um `deployer` abre a lista, **Then** vê o estado vazio com a ação de criar serviço.
4. **Given** porta fora de 1 a 65535, réplicas menores que 1 ou classe `custom` fora dos limites, **When** o formulário é enviado, **Then** cada campo inválido mostra o motivo junto dele.
5. **Given** um serviço com releases retidas, **When** um `deployer` escolhe uma release e confirma o rollback, **Then** a tela acompanha a operação como na US1.
6. **Given** uma release fora das 10 retidas, **When** o rollback é pedido, **Then** a tela mostra `ReleaseNotRetained` com a correção.

---

### User Story 3 - Acompanhar logs e métricas (Priority: P2)

Um membro do projeto vê os logs ao vivo do serviço, filtrados por release e réplica, e as métricas por réplica dos últimos 30 dias.

**Why this priority**: É o diagnóstico depois de um deploy. A CLI cobre o caso hoje, então vem depois da US1 e da US2.

**Independent Test**: Abrir os logs de um serviço que emite linhas e ver as linhas chegarem; derrubar a conexão e ver a reconexão continuar da mesma posição.

**Acceptance Scenarios**:

1. **Given** um serviço emitindo linhas, **When** a pessoa abre os logs, **Then** as linhas aparecem ao vivo, com filtro por release e por réplica.
2. **Given** a conexão do stream cai, **When** ela volta, **Then** a tela mostra "reconectando" e retoma sem perder a posição.
3. **Given** uma pessoa que não é membro do projeto, **When** ela abre os logs, **Then** recebe "não encontrado" (FR-047).
4. **Given** um serviço parado, **When** a pessoa abre os logs, **Then** vê o vazio explicando que não há histórico de logs.

---

### User Story 4 - Domínios, segredos e bancos (Priority: P2)

Um `admin` associa um domínio próprio e vê o registro TXT que precisa criar. Ele também cadastra segredos do projeto, conecta um storage S3 compatível, cria um banco e restaura o banco para um momento escolhido.

**Why this priority**: Completa o que uma aplicação de produção precisa, mas cada parte já tem caminho na CLI.

**Independent Test**: Associar um domínio e ver o TXT; criar um segredo e ver só os metadados; conectar um storage, criar um banco e fazer uma restauração até `awaiting_confirmation`, confirmando a troca.

**Acceptance Scenarios**:

1. **Given** um domínio novo, **When** o `admin` o associa, **Then** a tela mostra o estado `pending_verification` e o TXT a publicar.
2. **Given** o TXT ainda não publicado, **When** o `admin` pede a verificação, **Then** a tela mostra `NotVerified` com a correção.
3. **Given** um segredo salvo, **When** a lista é exibida, **Then** ela mostra nome, escopo e versão, nunca o valor.
4. **Given** um ambiente que não é preview e uma organização sem storage, **When** o `admin` cria um banco, **Then** a tela mostra `StorageRequired` com link para a tela de armazenamento.
5. **Given** um teste de storage que falha, **When** o resultado chega, **Then** a tela mostra qual operação falhou (gravar, ler, listar ou apagar).
6. **Given** uma restauração em `awaiting_confirmation`, **When** o `admin` confirma, **Then** o tráfego troca para a instância nova; **When** ele descarta, **Then** a instância nova é apagada e a original continua.
7. **Given** um momento fora da janela de retenção, **When** a restauração é pedida, **Then** a tela mostra `OutsideRetention` com a correção.

---

### User Story 5 - Operar VMs e o acesso (Priority: P3)

Um `owner` ou `admin` emite um token de registro de VM, vê o estado das VMs, faz cordon, uncordon, drain, manutenção e descomissionamento. Também gerencia membros e tokens de API.

**Why this priority**: É a operação da plataforma e do acesso, feita por poucas pessoas e já coberta pela CLI.

**Independent Test**: Emitir um token de registro e vê-lo uma única vez; adicionar um membro buscando pelo e-mail; criar um token de API com expiração e revogá-lo.

**Acceptance Scenarios**:

1. **Given** um `admin`, **When** ele emite um token de registro, **Then** o token aparece uma vez, com a validade, e some ao sair da tela.
2. **Given** um drain que quebraria a disponibilidade, **When** ele é pedido, **Then** a tela mostra `DrainWouldBreakAvailability` com a causa e a correção do servidor.
3. **Given** uma VM sem contato há mais de 60 s, **When** a lista é exibida, **Then** a VM aparece como "sem contato".
4. **Given** o último `owner` da organização, **When** alguém tenta rebaixá-lo ou removê-lo, **Then** a tela mostra `LastOwner` com a correção.
5. **Given** um token de API sem expiração, **When** ele é criado, **Then** a tela mostra `ExpiryRequired`.
6. **Given** um token criado, **When** a tela o exibe, **Then** ele aparece uma única vez, com aviso para copiar agora.

---

### User Story 6 - Aprovar o login da CLI e cuidar da própria conta (Priority: P3)

Uma pessoa aprova no navegador o login da CLI (device flow), configura o 2FA e vê as próprias sessões.

**Why this priority**: Desbloqueia o login da CLI, que hoje é um stub, e o requisito de 2FA (RF-02).

**Independent Test**: Rodar o login da CLI, abrir `/device`, aprovar o código e ver a CLI conectada.

**Acceptance Scenarios**:

1. **Given** um código válido, **When** a pessoa aprova, **Then** a tela mostra "CLI conectada".
2. **Given** um código expirado ou inválido, **When** a pessoa o informa, **Then** a tela mostra o motivo e como gerar outro.
3. **Given** uma pessoa sem 2FA, **When** ela entra, **Then** o painel a leva à configuração do 2FA antes de qualquer outra tela.

### Edge Cases

- Sessão expira no meio de um formulário: o painel leva para `/login` e, ao voltar, a rota é a mesma. O conteúdo digitado não é guardado em armazenamento do navegador quando contém segredo.
- O mesmo envio chega duas vezes (`DuplicateRequest`): a tela mostra o resultado original, não um erro.
- Dois deploys no mesmo serviço: o segundo espera ou é recusado, com a causa do servidor.
- Painel fora do ar: tela de erro com a causa, avisando que os apps seguem no ar. Nenhuma ação promete gravar.
- Recurso de outra organização ou projeto sem papel: "não encontrado", igual a um recurso inexistente.
- Stream com mais de 1.000 linhas por segundo: a tela descarta as linhas antigas e avisa, sem travar a interação.
- Banco em ambiente preview: a tela mostra "sem backup".
- Storage inacessível: o banco segue no ar e a tela mostra o alerta.
- Painel reinicia no meio de uma restauração: a tela mostra "retomando" e não cria instância duplicada.

## Requirements *(mandatory)*

### Functional Requirements

**Sessão e segurança de navegador (RNF-07, D-7)**

- **FR-001**: When uma rota protegida é aberta sem sessão válida, the system MUST redirecionar para `/login` e, depois do login, voltar à rota original.
- **FR-002**: When a pessoa entra, the system MUST exigir SSO e o segundo fator. Quem não tem 2FA MUST ser levado à configuração (S03) antes de qualquer outra tela.
- **FR-003**: When a sessão é criada, the system MUST guardá-la só num cookie `HttpOnly`, `Secure` e `SameSite=Strict`. Nenhum token de sessão, de API ou de registro MUST ficar em armazenamento do navegador acessível a script nem na URL.
- **FR-004**: When uma mutação chega sem o cabeçalho anti-CSRF ou com `Origin` diferente da origem do painel, the system MUST recusá-la e registrar a negação.
- **FR-005**: When um canal de stream é aberto, the system MUST validar o cookie de sessão e o `Origin` no handshake e recusar o canal se algum dos dois falhar.
- **FR-006**: When o painel é servido, the system MUST enviar uma CSP sem `unsafe-inline` e sem `unsafe-eval` para script, que só permite carregar código da própria origem.
- **FR-007**: When o painel registra eventos de tela, the system MUST omitir valores de segredo, tokens e credenciais.
- **FR-008**: When a pessoa sai, the system MUST invalidar a sessão no servidor e fechar os streams abertos.

**Comportamento comum das telas**

- **FR-010**: When o servidor devolve um erro tipado, the system MUST mostrar a causa e a correção que vieram do servidor, sem stacktrace.
- **FR-011**: When o servidor devolve `ValidationError`, the system MUST mostrar a mensagem junto do campo apontado.
- **FR-012**: When uma mutação é gravada e ainda não convergiu, the system MUST mostrar o estado "convergindo" e nunca "concluído".
- **FR-013**: When uma operação longa está ativa, the system MUST mostrar a fase atual e retomar a mesma operação depois de recarregar a página.
- **FR-014**: When um stream cai, the system MUST mostrar "reconectando" e retomar da última posição recebida.
- **FR-015**: When uma lista está vazia, the system MUST mostrar o estado vazio da tela, com a próxima ação permitida ao papel da pessoa.
- **FR-016**: When uma ação não é permitida ao papel da pessoa, the system MUST mostrar a ação desabilitada, com o papel que falta (D-6).
- **FR-017**: When um token (de registro de VM ou de API) é criado, the system MUST exibi-lo uma única vez e não permitir recuperá-lo depois.
- **FR-018**: When a pessoa escolhe o tema, the system MUST aplicar o tema claro ou o escuro do design system. Sem escolha, MUST seguir a preferência do sistema operacional.

**Telas (S01 a S18)**

- **FR-020**: S01 a S03 MUST cobrir login com SSO e 2FA, aprovação do login de dispositivo da CLI e a configuração de 2FA com a lista de sessões.
- **FR-021**: S04 e S05 MUST listar e criar projetos e ambientes. A lista de projetos MUST mostrar só os projetos em que a pessoa tem papel.
- **FR-022**: S06 a S08 MUST listar, criar e editar serviços, publicar imagem por digest, listar as releases retidas e fazer rollback.
- **FR-023**: S09 MUST mostrar os logs ao vivo, filtrados por release e réplica, e as métricas por réplica dos últimos 30 dias. Logs: ao vivo e, ao abrir, a última 1 h (D-8). Métricas em gráfico com período 1 h, 24 h ou 7 d.
- **FR-024**: S10 MUST mostrar o subdomínio automático, associar domínio próprio, exibir o TXT, verificar, remover e mostrar os estados do domínio, com alerta a 21 dias do vencimento se a renovação falhou.
- **FR-025**: S11 MUST listar metadados, criar ou versionar e apagar segredos nos escopos organização, projeto e serviço (D-4). Um segredo aparece com ícone de cadeado; as variáveis compartilhadas do projeto ficam num grupo recolhível. Não há valor por ambiente na tela: o ambiente vem do seletor no topo do projeto, que abre em `production`.
- **FR-026**: S12 MUST conectar, testar, listar e remover storage S3 compatível, com aviso quando não há Object Lock e com a lista de dependentes quando a remoção dá `InUse`.
- **FR-027**: S13 e S14 MUST listar, criar e apagar bancos, mostrar a idade do último backup e o atraso do WAL frente ao RPO de 5 min, pedir restauração para um momento e confirmar ou descartar a troca. O drawer do banco MUST deixar escolher a frequência da cópia completa (6 h, 12 h, diária com horário, semanal) e a expiração dos backups (7, 14, 30 dias ou personalizada), e mostrar a janela de recuperação: ponto mais recente, última cópia completa e ponto mais antigo.
- **FR-028**: S15 e S16 MUST listar VMs com estado, emitir token de registro e executar cordon, uncordon, drain, manutenção (entrar e sair) e descomissionamento, este com confirmação.
- **FR-029**: S17 MUST listar membros da organização e do projeto, achar uma pessoa pelo e-mail, trocar o papel e remover.
- **FR-031**: The Dashboard MUST mostrar, nesta ordem, os projetos recentes com estado e resumo de serviços, os alertas abertos e os deploys recentes, com quatro números de resumo no topo (serviços, saudáveis, alertas, servidores).
- **FR-032**: Activity MUST listar os eventos de auditoria da organização, filtráveis por pessoa, recurso e resultado, com negações marcadas.
- **FR-033**: O detalhe de servidor MUST abrir em Overview com, nesta ordem, a saúde em uma frase, gráficos de CPU, memória e disco (1 h, 24 h, 7 d), os componentes (agente, edge, Docker) com versão e as ações "pausar novos deploys" (cordon) e "tirar os serviços" (drain). A aba Services MUST listar o que roda no servidor e, num drain bloqueado, o que impede a saída.
- **FR-034**: A navegação MUST ter Dashboard, Projects, Servers, Monitors e Activity, com Settings embaixo. Monitors fica visível como "em breve" até a fase em que entra.
- **FR-035**: Criar projeto MUST ser um fluxo guiado de três passos (Source, Configure, Deploy). Na fase 1 a fonte é imagem Docker por digest; cada serviço é configurado num drawer com abas e marca de pendência na aba.
- **FR-030**: S18 MUST listar, criar (com escopo, papel e expiração obrigatória) e revogar tokens de API, mostrando os inativos como inativos.

**Papéis (D-5)**

- **FR-040**: When alguém cria projeto ou ambiente, the system MUST exigir `admin+`.
- **FR-041**: When alguém cria ou edita serviço, publica ou faz rollback, the system MUST exigir `deployer+`.
- **FR-042**: When alguém gerencia membros de projeto, the system MUST exigir `admin+`. Membros da organização MUST exigir `owner`.
- **FR-043**: When alguém cria ou revoga o próprio token de API, the system MUST permitir a qualquer membro. Tokens de outras pessoas MUST exigir `admin+`.
- **FR-044**: When alguém pede, confirma ou descarta uma restauração, the system MUST exigir `admin+`.
- **FR-045**: When alguém lista metadados de segredo, the system MUST exigir `deployer+`. Escrever MUST exigir `admin+`. O valor só MUST ser mostrado por reveal auditado (fase 2).
- **FR-046**: Domínios, storage, bancos e VMs MUST exigir `admin+` (VMs: `owner` ou `admin`).
- **FR-047**: When alguém pede um recurso de outra organização ou de um projeto em que não tem papel, the system MUST responder como "não encontrado" e registrar a negação.

**Contrato (lacunas da fase 1; o contrato muda por esta spec)**

- **FR-050**: The `PanelRpc` MUST ganhar `service.list` (G-01), `domain.list` (G-02), `database.list` (G-03), `member.list` e busca de pessoa por e-mail (G-04), `apiToken.list` (G-05) e `operation.get` ou `operation.list` por recurso (G-06).
- **FR-051**: The `PanelRpc` MUST ganhar a saída da manutenção de VM (G-14) e expor `last_backup_at` e `wal_lag_s` no banco (G-10, só esses dois campos).
- **FR-052**: The `PanelRpc` MUST ganhar `restore.list` (G-07), para que S14 mostre a restauração em andamento depois de recarregar a página.
- **FR-054**: The `PanelRpc` MUST ganhar leitura de séries de métricas por servidor (CPU, memória, disco) para FR-033 e um resumo da organização para FR-031.
- **FR-055**: The `PanelRpc` MUST expor `audit.page`, consulta de auditoria paginada (a `audit.query` da CLI não muda), para FR-032.
- **FR-056**: O banco MUST poder ser alcançado de fora só pelo túnel da CLI (`scalia db tunnel`), ligado no drawer do banco; desligado, só serviços do projeto conectam.
- **FR-053**: Toda mudança no contrato MUST ser aditiva (versão 1 continua válida para a CLI).

**Requisitos do protótipo (incluídos em 2026-11-27 a partir do canvas Doop)**

- **FR-057**: When o Dashboard lista projetos, the system MUST marcar cada projeto como `deploying` (algum serviço com deploy ativo), `degraded` (algum serviço reprovado no health check, com o nome dele) ou `idle` (nenhum serviço com release), sempre com texto, não só cor.
- **FR-058**: When um deploy está ativo num serviço, the system MUST desabilitar a ação de publicar, mostrar a fase atual (`pending`, `scaling_new`, `health_wait` com réplicas saudáveis de total, `shifting_traffic`, `done`) e manter a release anterior no ar até a convergência.
- **FR-059**: When um deploy falha no health check, the system MUST mostrar, junto da fase que falhou, as últimas linhas de log das réplicas novas e o resultado do rollback (release N segue no ar, tráfego não mudou), com a causa vinda do servidor (FR-010).
- **FR-060**: When a pessoa pede exportação da auditoria, the system MUST exportar os eventos com os filtros ativos pelo procedimento `audit.export` já existente, mostrando "em andamento" e "pronta" (screens.md, S19).
- **FR-061**: When a pessoa abre Settings · General, the system MUST mostrar nome da organização, domínio base, fuso horário, notificações por e-mail (monitor fora do ar, certificado) e a versão do painel com a ação "verificar agora". A edição depende de procedimentos que não existem no `PanelRpc` hoje: entram como aditivos (FR-053) ou ficam de fora (ver Conflicts).

### Key Entities

Nenhuma entidade nova. A web lê e escreve as entidades de `specs/001-foundation-mvp/data-model.md` (organização, projeto, ambiente, serviço, release, operação, domínio, segredo, storage, banco, restauração, VM, membro, token de API) pelo `PanelRpc`. A sessão de navegador é a do Better Auth (ADR-036).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Uma pessoa com papel `deployer` publica uma imagem por digest pela web, do login até ver a fase `done`, em no máximo 3 minutos mais o tempo da operação.
- **SC-002**: As telas desta spec mostram cada estado listado em `screens.md` §3.2 (vazio, carregando, erro, sem permissão, específicos), verificado por um teste por estado.
- **SC-003**: Zero tokens ou valores de segredo em armazenamento do navegador, na URL ou nos logs de tela, verificado por inspeção automatizada ao fim de cada teste de ponta a ponta.
- **SC-004**: 100% das mutações enviadas sem cabeçalho anti-CSRF ou com `Origin` estranho são recusadas.
- **SC-005**: O stream de logs recebe 1.000 linhas por segundo por 60 segundos sem que um clique ou digitação leve mais de 100 ms para responder (RNF-22).
- **SC-006**: As telas passam na verificação de acessibilidade WCAG 2.2 AA sem violação crítica, nos dois temas.
- **SC-007**: Cada tela usa só componentes e tokens do design system do Doop, verificado contra o frame aprovado da tela.
- **SC-008** (post-release): 80% dos deploys de quem usa a web terminam sem a pessoa precisar abrir a CLI.

## Assumptions

- Idioma da interface: inglês, como na spec 001 (D-3). Este documento é em português.
- O MVP tem uma organização. O seletor de organização fica oculto (D-12).
- O vocabulário de estado (D-13) é definido junto dos protótipos no Doop e vale para web e CLI.
- O canal de logs e o de operações são os streams que já existem no `PanelRpc` (`logs.tail`, `operation.watch`).
- Os papéis seguem o RF-03 (`owner`, `admin`, `deployer`, `viewer`, `secret-reader`). `infra-admin` (D-10) fica fora da fase 1.
- O painel e a API ficam atrás da mesma origem em produção. Em desenvolvimento, um proxy faz o mesmo papel.
- As telas de S01 a S03 usam as rotas do Better Auth, fora do `PanelRpc`.

## Interfaces

Os frames estão no canvas https://design.beyondthebytes.com.br/c/tAq7hTzYlC, organizados por fluxo. Link de um frame: `…/c/tAq7hTzYlC?frame=<id>`. Tokens: `--color-*` (frame, surface, card, text, text-muted, primary, success, warning, danger, focus), `--radius-*`, `--font-sans` (Inter), `--font-mono` (JetBrains Mono) e `--text-*`. O tema vem de `data-doop-theme`. Divergências entre protótipo e spec estão em Conflicts.

| Kind | Name | Frame (UI) / behavior summary | States or errors to cover | Breaking? |
|---|---|---|---|---|
| screen | S01 `/login`, `/login/2fa` | fNIw4o2y8E, BBxouYU6Yn | carregando, SSO recusado, 2FA pendente, 2FA ausente, código expirado | no |
| screen | S02 `/device` | wO8evkPsg9, l8AkXtfuOC | código expirado, código inválido, sem acesso à organização, 2FA ausente, sucesso | no |
| screen | S03 `/account/security` | 20G5Q_qH6H | 2FA não configurado, falha ao ativar | no |
| screen | S04 `/orgs/:orgId/projects` | rbThO1EwAd, ycCRvkYbLU | vazio, sem papel em projeto, `SlugTaken`, slug inválido | no |
| screen | S05 `{p}/envs` | UBly-SXe-X | vazio, nome repetido | no |
| screen | S06 `{e}/services`, `/new` | EPtAtaYZsd, mjDSueiRFU | vazio, porta, réplicas e classe inválidas | no |
| screen | S07 `{s}` | b_fFtJRYne | sem release, `ImageNotDigest`, `SignatureInvalid`, `NoCapacity`, health check falho, deploy concorrente, convergindo | no |
| screen | S08 `{s}/releases` | f66DDNgxkW | vazio, `ReleaseNotRetained`, `rolling_back` | no |
| screen | S09 `{s}/logs`, `{s}/metrics` | heq5DawJqO, ZBI7jhSkUT | vazio, `RateLimited`, reconectando, linhas descartadas, não encontrado | no |
| screen | S10 `{s}/domains` | 0lD-cnfdC6 | só subdomínio, estados do domínio, `NotVerified`, `HostTaken`, alerta de renovação | no |
| screen | S11 `{p}/secrets` | xeCif_oXRw | vazio, nome inválido, só metadados | no |
| screen | S12 `/orgs/:orgId/storage` | pXPNroGiXb | vazio, `StorageTestFailed`, sem Object Lock, `InUse` | no |
| screen | S13 `{e}/databases/:id`, `/new` | wONGdO0nMi | vazio, `StorageRequired`, preview sem backup, storage inacessível | no |
| screen | S14 `{e}/databases/:id/restore` | DAatSGmFqG | estados do `RestoreJob`, `OutsideRetention`, retomando | no |
| screen | S15 `/orgs/:orgId/vms` | t0ENjf1uvs | vazio, token exibido uma vez, estados da VM, sem contato | no |
| screen | S16 `/orgs/:orgId/vms/:vmId` | _iGzI9Ho-S, RNa8cYeYcG, 9MrOHcyenO | `DrainWouldBreakAvailability`, desvio de imagem, descomissionar | no |
| screen | S17 `/orgs/:orgId/members`, `{p}/members` | zvQC87tn6u | `LastOwner`, pessoa não encontrada, papel inválido | no |
| screen | S18 `/orgs/:orgId/tokens` | GJo0-CUOoh | vazio, token exibido uma vez, `ExpiryRequired`, inativo | no |
| screen | Dashboard `/` | 9xI28jo4cm | vazio (sem projetos), alertas abertos, sem deploys | no |
| screen | Activity `/activity` | 2I_6s9xt-y | vazio, negações, filtros sem resultado | no |
| screen | New project (Source, Configure, Deploy) | 2_J8pl16xB, Qvn4Z-Aqvh, NFmEAAoTrP, WCBu52Sjth | `ImageNotDigest`, pendência de configuração, deploy falho | no |
| screen | Service drawer (abas) | F9fFGuOcQr, p7smpDe3li, ybsa8HxBy_, OSh9WXG0xW, DG5Q9zW_ZQ | aba com pendência, campo inválido | no |
| screen | Database drawer (Database, Backups, Connect, Scale) | cA89TYJmXY, _Tjnkfi9hz, WWL8iMTcPp, nxHkrtu4FD (recovery points) | sem destino de backup (`StorageRequired`), preview sem backup, serviço sem acesso ao banco | no |
| screen | Deploy drawer (escolher o que publicar) e Deploy falho | 46jL4UPz6C, qeQzqb1auM | deploy ativo (ação desabilitada, FR-058), falha no health check com rollback (FR-059) | no |
| screen | Settings · General `/settings` | Hr8iJ__xT7 | nome da organização, notificações, versão do painel (FR-061) | no |
| screen | Project · Overview `{p}` | voQ3RaajeS | ambientes com estado; resumo de tráfego e auto deploy por git (ver Conflicts) | no |
| screen | Monitors (fora da fase 1, FR-034) | 7gSNKhmA4v | down, aviso, subindo; filtros (ver Conflicts) | no |
| screen | Logo · Scalia (F1) | 6dMUoWwhEW | marca de referência, sem FR | no |
| flow | Fluxo 1 a 11 (faixas de rótulo em português, mapeiam telas) | hi7_bRv2Jj, nJCuMjvhk-, Jj5zbxgwLL, unaWXmiWPB, kp-yt7JgOp, C3blarSL78, 4QICmvN8tP, uj3L5XOjuY, vv6aO4UHjs, QUghnnoRnl, U_WYqgJUEz | mapa de fluxo S01 a S31; não é UI | no |
| design system | Componentes (46 frames) e temas | Componentes · Tema escuro LDLuaDKP7M, Componentes · Tema claro Qoc5XUgPcz; componentes: Button, Chip, Badge, Status, Switch, Checkbox, Avatar, FormField, SearchField, Segmented, Tabs, NavItem, ListRow, Card, EmptyState, Callout, Toast, Dialog, Menu, Tooltip, Meter, Step, Select, OptionCard, CodeBlock, Text, Sidebar, PageHeader, AppNav, AppShell, GroupLabel, RowGroup, ProjectRow, StatTile, SettingsNav, WizardSteps, FlowShell, Drawer, SourceTile, CatalogTile, ServiceCard, SettingsSection, SettingRow, Modal, Disclosure, VarRow | temas `dark` (padrão em `:root`), `light`, `dark-contrast`, `light-contrast` (ver Conflicts) | — | no |
| reference | Telas das fases 2 a 4 (fora desta spec) | S20 gr7hKixzue, S21 LhchsRlyha, S22 kbfxV73oVF, S24 so_YYHL9yS, S25 2tzLJ1QkZM, S26 2GmovFznsq, S27 ERXsmPUxFV, S28 RebaZbv8Uk, S29 2qNiezYDJH, S30 Uw8qM-BgMo, S31 nAP_ubgp2Q | só referência (Out of Scope) | — | no |
| API | `PanelRpc` procedimentos de FR-050 a FR-055 | listas e leituras novas | `Unauthenticated`, `NotFound`, `ValidationError` | no: aditivo na v1 |
| API | Handshake de stream (FR-005) | valida cookie e `Origin` | sem sessão, `Origin` estranho | no |

## Conflicts

Divergências entre o protótipo Doop e esta spec. O texto da spec foi mantido; cada linha é uma decisão para um humano.

| # | Topic | Spec (mantida) | Protótipo (Doop) | Decisão |
|---|---|---|---|---|
| C-01 | Contagem de componentes (D-1) | D-1: "26 componentes" | 46 frames de componente e 2 folhas de tema | Confirmar a contagem e corrigir D-1 |
| C-02 | Filtros da Activity | FR-032: pessoa, recurso e resultado (screens.md S19: escopo, ação e período) | Filtros: Everyone, All actions, Last 7 days | Escolher o conjunto de filtros |
| C-03 | Fonte do deploy | FR-022, FR-035 e S07: só imagem por digest na fase 1 | Drawer oferece "From a commit" e "Redeploy current" | Manter só digest, ou incluir commit (repositório, fase 3) |
| C-04 | Estratégia de rollout e migração | Sem estratégia na spec; migração é fase 3 (RF-16) | Escolha "Rolling" / "All at once"; checkbox "Run migration first" | Manter, mover para a fase 3 ou remover; confirmar se `deploy.start` aceita estratégia |
| C-05 | Fases do deploy | FR-013 e Interfaces: pending, scaling_new, health_wait, shifting_traffic, done, rolling_back | Deploy falho mostra a etapa "Built from main" | Decidir se há etapa de build na fase 1 (digest não tem build) |
| C-06 | Sugestão de correção em falha | screens.md §3.1: a correção vem do servidor, a tela não inventa | Deploy falho oferece "Add secret" para `RECEIPTS_BUCKET`, tirado do log | Manter só a correção do servidor, ou aceitar sugestão no cliente |
| C-07 | Monitors | FR-034: Monitors visível como "em breve" | Tela completa (7gSNKhmA4v) com Down, Warning, Up e filtros | Mostrar "em breve" na fase 1 ou a tela |
| C-08 | Períodos e gráficos de métricas | FR-023: 1 h, 24 h, 7 d; o primeiro parágrafo de FR-023 fala em 30 dias; Out of Scope: fase 1 mostra CPU, memória e requisições | Períodos 24 h, 7 d, 30 days; gráfico extra de p95 | Escolher os períodos (FR-023 se contradiz) e se p95 entra na fase 1 |
| C-09 | Navegação | FR-034: Dashboard, Projects, Servers, Monitors, Activity, Settings embaixo. screens.md §4: menu com Armazenamento, VMs, Membros, Tokens etc. | Armazenamento aparece em Settings (S12 · Settings · Backup destination) | Escolher um modelo de navegação |
| C-10 | Vocabulário de servidor (D-13) | "VM" (S15, S16, FR-028, rota `/vms`); estados ready, cordoned, draining, maintenance, unreachable, drift | Rótulos "Servers", "Online", "Moving services off", "Not answering", "Update available" | Fechar o vocabulário do D-13 e alinhar spec e frames |
| C-11 | Temas | FR-018: claro ou escuro; segue o sistema quando não há escolha | Quatro temas: escuro (padrão em `:root`), claro, dark-contrast, light-contrast; nenhuma regra de preferência do sistema nos frames lidos | Decidir se os temas de contraste entram na fase 1 e qual é o padrão |
| C-12 | Visão geral do projeto | Fase 1 só por digest (FR-022); nenhum procedimento de tráfego em FR-050 a FR-055 | Auto deploy por git por ambiente e tráfego de 24 h (requisições, IPs, p95, 5xx) | Tirar git e tráfego da fase 1, ou criar procedimentos aditivos (FR-053) |
| C-13 | Ligação banco e serviço | Nenhum FR; Out of Scope cita só engine e réplicas | Aba Connect: serviços ligados recebem `DATABASE_URL` com usuário e senha próprios; acesso "Private" ou "CLI tunnel" (FR-056) | Decidir o modelo de ligação e a regra de credencial (afeta segurança) |
| C-14 | Itens da fase 2 na tela de servidores | S21 pools e S22 patches são fase 2 (Out of Scope) | Tela de servidores mostra coluna Pool e abas Pools e Patches | Esconder na fase 1 ou manter como referência |
| C-15 | Reveal de segredo na Activity | Reveal é fase 2 (Out of Scope) | Tile "Secret reveals" e evento de reveal negado | Manter o tile na fase 1 ou remover |
| C-16 | Frames ausentes | S13 cita o frame wONGdO0nMi, que não está no canvas (só existem os frames de drawer); S23 não tem frame | — | Pedir ao designer a tela S13 e o frame S23 |

## Personal Data

- E-mail e nome da pessoa: para login, busca de membro (S17) e exibição de autoria. Ficam no banco do painel (Better Auth). Retidos enquanto a conta existir. Visíveis a membros da mesma organização.
- Sessões ativas (IP e agente do navegador): para a pessoa ver e encerrar as próprias sessões (S03). Ficam no banco do painel até a sessão expirar. Visíveis só à própria pessoa.
- O painel não guarda dado pessoal no navegador além do cookie de sessão.

## Business Rules

```mermaid
flowchart TD
  A[Pedido do painel] --> B{Sessão válida? FR-001}
  B -- não --> L[Redireciona para /login FR-001]
  B -- sim --> C{Tem 2FA? FR-002}
  C -- não --> S3[Leva a S03 FR-002]
  C -- sim --> D{Mutação?}
  D -- sim --> E{CSRF e Origin ok? FR-004}
  E -- não --> X[Recusa e registra FR-004]
  E -- sim --> F
  D -- não --> F{Recurso na org e projeto da pessoa? FR-047}
  F -- não --> N[Não encontrado FR-047]
  F -- sim --> G{Papel suficiente? FR-040 a FR-046}
  G -- não --> P[Ação negada FR-016]
  G -- sim --> H[Executa e mostra convergindo FR-012]
  H --> I{Operação longa? FR-013}
  I -- sim --> J[Mostra fases até done ou rolling_back FR-013]
  I -- não --> K[Mostra resultado FR-010]
```

## Out of Scope

- Telas das fases 2 a 4 (S19 a S31), Monitors, as fontes GitHub, template e Compose do novo projeto, e o reveal de segredo (fase 2). Os frames existem no Doop como referência.
- Seletor e criação de organização (G-08, D-12).
- Excluir projeto, ambiente e serviço (G-09).
- Campos de serviço e ambiente das fases 2 a 4 (G-11, G-12) e engine e réplicas de banco (resto de G-10).
- Lista de séries de métricas configurável (G-16): a fase 1 mostra CPU, memória e requisições.
- Restyling das telas com impeccable: a fonte visual é o Doop.
