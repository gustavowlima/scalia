# Feature Specification: Fundação do Scalia (Fase 1 / MVP)

**Feature Branch**: `001-foundation-mvp`

**Created**: 2026-11-27

**Status**: Approved

**Input**: User description: "Fase 1 (Fundação) do Scalia, PaaS seguro self-hosted, conforme o PRD (Escopo do MVP: RF-01 a RF-04, RF-10 a RF-12, RF-20 a RF-22, RF-30, RF-31, RF-35, RF-40, RF-42, RF-43, RF-49, RF-50, RF-51, RF-57, RF-60, RF-62, RF-65; RNF-01 a RNF-07, RNF-09, RNF-11, RNF-12, RNF-14, RNF-31, RNF-32) e os ADRs. Um time interno faz deploy por imagem assinada, com isolamento de kernel, TLS, segredos, Postgres gerenciado opcional com backup PITR no S3 da organização, logs ao vivo e gestão de VMs no painel, em VMs com SO imutável. Portão: deploy ponta a ponta de 3 apps internos; tráfego estável 24 h com painel desligado; VM reiniciada religa apps sem painel; restore PITR testado. Banco externo em rede privada fica fora (adiado)."

Referências: `PRD — PaaS seguro self-hosted.md` (requisitos RF/RNF) e `ADRs — PaaS seguro self-hosted.md` (decisões técnicas). Esta spec descreve o comportamento esperado; as escolhas de tecnologia ficam nos ADRs e no plano.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Publicar um app a partir de uma imagem assinada (Priority: P1)

Um desenvolvedor do time interno cria um projeto e um ambiente, informa a imagem do app (por digest, assinada pelo CI da organização), define porta e health check, e publica. O app fica acessível num subdomínio automático com TLS. Ao publicar uma nova versão, o tráfego só muda se a nova versão passar no health check; senão a versão anterior continua servindo e o erro é explicado.

**Why this priority**: é o fluxo central do produto. Sem ele, nada mais tem valor.

**Independent Test**: publicar um app de exemplo, acessar a URL com TLS válido, publicar uma versão quebrada e confirmar que o tráfego segue na versão anterior com mensagem explicando a falha.

**Acceptance Scenarios**:

1. **Given** um projeto com ambiente `prod` e uma imagem assinada, **When** o desenvolvedor publica o serviço, **Then** o app responde no subdomínio automático do ambiente com certificado TLS válido.
2. **Given** um serviço no ar na release N, **When** a release N+1 falha no health check, **Then** o tráfego continua na release N, a release N+1 fica marcada como falha e o painel mostra causa e correção sugerida.
3. **Given** um serviço com releases retidas, **When** o desenvolvedor escolhe "voltar para a release N-2", **Then** o tráfego passa para a release N-2 após o health check.
4. **Given** uma imagem sem assinatura válida ou referenciada por tag em vez de digest, **When** alguém tenta publicá-la, **Then** a publicação é recusada com mensagem explicando o motivo.

---

### User Story 2 - Acesso seguro e isolado por projeto (Priority: P1)

Pessoas entram por SSO com 2FA e só veem e alteram os projetos em que têm papel. Integrações usam tokens de API com escopo e expiração. Apps de projetos diferentes não se enxergam na rede, não alcançam o host, as VMs da plataforma nem o painel, e rodam com isolamento de kernel e limites de recursos.

**Why this priority**: segurança é a primeira prioridade do produto; o MVP não pode ser liberado sem isolamento.

**Independent Test**: com dois projetos no ar, tentar a partir de um app conexões para o outro projeto, para o endereço de metadados da nuvem e para as VMs; todas devem falhar. Com um usuário `viewer`, tentar publicar; deve ser negado.

**Acceptance Scenarios**:

1. **Given** um usuário sem papel no projeto B, **When** ele tenta ver ou alterar o projeto B, **Then** o acesso é negado e a tentativa é registrada.
2. **Given** apps dos projetos A e B em VMs diferentes, **When** o app de A tenta abrir conexão com o app de B, **Then** a conexão é bloqueada.
3. **Given** um app em execução, **When** ele tenta acessar faixas de rede privadas, o endereço de metadados da nuvem ou as VMs da plataforma, **Then** a conexão é bloqueada.
4. **Given** dois serviços do mesmo ambiente, **When** um chama o outro pelo nome interno, **Then** o nome resolve e a conexão funciona.
5. **Given** um app que tenta usar mais memória que o limite definido, **When** o limite é atingido, **Then** só aquela réplica é afetada e o evento aparece no painel.
6. **Given** um token de API expirado ou fora do escopo, **When** ele é usado, **Then** a chamada é recusada.

---

### User Story 3 - Segredos entregues com segurança (Priority: P1)

O desenvolvedor cadastra segredos com escopo (organização, projeto, ambiente, serviço). Cada release usa uma versão imutável dos segredos. O app recebe os segredos como arquivo, os valores nunca aparecem em claro no banco do painel e são redigidos nos logs.

**Why this priority**: todo app real precisa de credenciais; vazamento é o risco mais comum.

**Independent Test**: cadastrar um segredo, publicar um app que o imprime no log, e confirmar que o app lê o valor, o log mostra o valor redigido e o banco do painel guarda só o valor cifrado.

**Acceptance Scenarios**:

1. **Given** um segredo no escopo do ambiente, **When** uma release é publicada, **Then** o app lê o valor do arquivo entregue e a release registra a versão do segredo usada.
2. **Given** um segredo alterado depois de uma release, **When** a release antiga é reiniciada, **Then** ela continua usando a versão antiga até uma nova release.
3. **Given** um app que imprime o valor de um segredo, **When** o log é exibido, **Then** o valor aparece redigido.
4. **Given** uma cópia do banco do painel, **When** alguém a lê, **Then** nenhum valor de segredo está legível.

---

### User Story 4 - Apps continuam no ar sem o painel (Priority: P1)

Se o painel cair ou for desligado, os apps continuam servindo tráfego. Se uma VM reiniciar com o painel fora, ela religa sozinha os apps que rodava, com os segredos que já tinha.

**Why this priority**: é um dos portões da fase e um diferencial do produto.

**Independent Test**: desligar o painel por 24 h com tráfego contínuo e reiniciar uma VM nesse período; os apps devem voltar sem intervenção.

**Acceptance Scenarios**:

1. **Given** apps no ar, **When** o painel fica desligado por 24 h, **Then** o tráfego continua sem erros causados pela ausência do painel.
2. **Given** o painel desligado, **When** uma VM reinicia, **Then** os apps que ela rodava voltam com a mesma release e os mesmos segredos.
3. **Given** o painel voltou, **When** ele reconecta às VMs, **Then** o estado mostrado no painel converge para o estado real sem ações duplicadas.

---

### User Story 5 - Postgres gerenciado com backup e restore (Priority: P2)

O desenvolvedor adiciona, se quiser, um Postgres gerenciado ao ambiente. Antes, a organização conecta um storage S3 compatível próprio, que a plataforma valida. O banco recebe backup contínuo cifrado nesse storage, e o desenvolvedor pode restaurar para um momento escolhido numa instância nova, validar e trocar.

**Why this priority**: a maioria dos apps precisa de banco, mas o deploy por imagem já entrega valor sem ele; o restore testado é portão da fase.

**Independent Test**: conectar um storage, criar um banco, gravar dados, apagar uma tabela, restaurar para o minuto anterior em instância nova, validar os dados e trocar.

**Acceptance Scenarios**:

1. **Given** uma organização sem storage conectado, **When** alguém tenta criar um banco fora de preview, **Then** a criação é recusada com orientação para conectar um storage.
2. **Given** credenciais de storage informadas, **When** a organização conecta o storage, **Then** a plataforma testa gravar, ler, listar e apagar, informa se há proteção contra exclusão (Object Lock) e recusa a conexão se o teste falhar.
3. **Given** um banco criado, **When** o app é publicado, **Then** a string de conexão chega ao app como segredo.
4. **Given** um banco com backup contínuo, **When** o desenvolvedor pede restore para um horário dentro da janela de retenção, **Then** uma instância nova é criada com os dados daquele momento (perda máxima de 5 min) e a troca só acontece após confirmação.
5. **Given** o painel reinicia no meio de um restore, **When** ele volta, **Then** o restore continua de onde parou, sem instâncias órfãs.

---

### User Story 6 - Gestão de VMs no painel (Priority: P2)

O administrador registra uma VM com SO imutável usando um token de uso único. A VM aparece no painel com papel, capacidades e estado, e passa a receber réplicas. O administrador pode tirá-la do scheduling, drená-la, colocá-la em manutenção e descomissioná-la.

**Why this priority**: sem VMs não há onde rodar apps, mas o fluxo é usado poucas vezes e por poucas pessoas.

**Independent Test**: registrar duas VMs, publicar um app com duas réplicas, drenar uma VM e confirmar que as réplicas migram sem erro visível; descomissionar e confirmar que a VM perde acesso.

**Acceptance Scenarios**:

1. **Given** um token de registro válido, **When** a VM o usa, **Then** ela aparece no painel com papel e capacidades, e o token não pode ser reutilizado.
2. **Given** uma VM com réplicas, **When** o administrador a drena, **Then** as réplicas são recriadas em outra VM antes de serem removidas dela.
3. **Given** uma VM descomissionada, **When** ela tenta se conectar, **Then** a conexão é recusada.
4. **Given** uma VM cuja imagem do SO diverge da esperada, **When** o agente reporta o estado, **Then** o painel sinaliza o desvio.

---

### User Story 7 - Logs e métricas ao vivo (Priority: P2)

O desenvolvedor acompanha ao vivo logs e métricas básicas (CPU, memória, reinícios, requisições) de cada serviço, filtrando por release e réplica, e entende falhas pelas mensagens de erro do painel.

**Why this priority**: é essencial para operar no dia a dia e para diagnosticar deploys com falha.

**Independent Test**: publicar um app que gera 1.000 linhas por segundo e confirmar que a CLI acompanha o fluxo sem perder linhas e que um usuário de outro projeto não acessa esses logs.

**Acceptance Scenarios**:

1. **Given** um serviço no ar, **When** o desenvolvedor acompanha os logs pela CLI, **Then** as linhas novas aparecem em até 5 s.
2. **Given** um serviço gerando 1.000 linhas por segundo, **When** os logs são acompanhados, **Then** o stream não perde linhas.
3. **Given** um usuário sem papel no projeto, **When** ele tenta ler os logs, **Then** o acesso é negado.
4. **Given** o painel fora do ar por 1 h, **When** ele volta, **Then** os logs desse período estão disponíveis.

---

### User Story 8 - Domínio próprio com TLS (Priority: P3)

O desenvolvedor associa um domínio próprio a um serviço. A plataforma pede prova de posse (registro TXT), e só depois emite o certificado e ativa a rota.

**Why this priority**: necessário para apps reais, mas o subdomínio automático já atende o início.

**Independent Test**: associar um domínio, publicar o TXT pedido, e acessar o serviço pelo domínio com TLS válido.

**Acceptance Scenarios**:

1. **Given** um domínio sem verificação de posse, **When** alguém tenta ativá-lo, **Then** nenhum certificado é emitido e o painel mostra o registro a criar.
2. **Given** posse verificada, **When** a verificação conclui, **Then** o serviço responde no domínio com TLS válido.
3. **Given** um certificado a 21 dias do vencimento, **When** a renovação falha, **Then** o painel alerta.

### Edge Cases

- Health check nunca fica saudável: a release falha após o tempo limite e o tráfego não muda.
- Todas as VMs sem capacidade para as réplicas pedidas: a publicação fica pendente com mensagem explicando o recurso faltante.
- Duas publicações simultâneas no mesmo serviço: a segunda espera ou é recusada; nunca as duas são aplicadas ao mesmo tempo.
- Reenvio da mesma operação (rede instável): aplicada uma única vez.
- Segredo removido enquanto uma release o usa: a release em execução continua; a próxima publicação falha com mensagem.
- Storage do backup inacessível ou credencial revogada: alerta ao dono do projeto; o banco continua no ar e a idade do último backup fica visível.
- Certificado do agente expira com o painel fora por mais de 24 h: apps seguem no ar; a VM reconecta quando o painel volta e emite novo certificado.
- VM perde conexão com o painel: réplicas seguem rodando; o painel mostra a VM como "sem contato" após 60 s.
- Domínio já associado a outro serviço ou projeto: recusado com mensagem.

## Requirements _(mandatory)_

### Functional Requirements

**Organização e acesso**

- **FR-001**: When um usuário cria organização, projeto, ambiente ou serviço, the system MUST manter a hierarquia organização → projeto → ambiente → serviço e aplicar permissões por organização e por projeto. (RF-01)
- **FR-002**: When uma pessoa faz login, the system MUST autenticá-la via SSO (OIDC) e exigir segundo fator. (RF-02)
- **FR-003**: When um usuário executa uma ação, the system MUST permiti-la só se o papel dele (owner, admin, deployer, viewer, secret-reader) no escopo autorizar, e registrar a negação. (RF-03)
- **FR-004**: When um token de API é usado, the system MUST aceitá-lo só dentro do escopo e da validade definidos na criação. (RF-04)

**Deploy**

- **FR-010**: When um deploy é solicitado, the system MUST aceitar só imagem referenciada por digest e com assinatura válida da chave da organização, verificada na VM antes de executar. (RF-10, RNF-04)
- **FR-011**: When uma release nova é publicada, the system MUST substituir réplicas gradualmente e só mover tráfego para réplicas que passaram no health check; se falhar dentro do tempo limite, MUST manter a release anterior e marcar a nova como falha. (RF-11)
- **FR-012**: When um usuário pede rollback, the system MUST colocar no ar qualquer release retida (padrão: últimas 10). (RF-12)
- **FR-013**: When uma operação longa (deploy, restore, drain) é interrompida por reinício do painel, the system MUST retomá-la do último passo concluído. (RNF-31)
- **FR-014**: When a mesma operação é enviada mais de uma vez, the system MUST aplicá-la uma única vez. (RNF-32)

**Runtime e rede**

- **FR-020**: When uma réplica é criada, the system MUST executá-la com isolamento de kernel por padrão, sem privilégios de root no host. (RF-20, RNF-09)
- **FR-021**: When uma réplica abre conexão, the system MUST permitir só destinos do mesmo projeto e ambiente, o DNS interno e a internet pública, e bloquear outros projetos, faixas privadas, o endereço de metadados da nuvem e as VMs da plataforma. (RF-21)
- **FR-022**: When uma réplica é criada, the system MUST aplicar limites de CPU, memória, processos, disco, I/O e rede pela classe de recurso escolhida. (RF-22)
- **FR-023**: When um serviço consulta outro do mesmo ambiente pelo nome interno, the system MUST resolver para as réplicas saudáveis daquele serviço. (RF-35)

**Domínios**

- **FR-030**: When um ambiente é criado, the system MUST oferecer um subdomínio automático por serviço exposto, com TLS válido. (RF-30)
- **FR-031**: When um domínio próprio é associado, the system MUST exigir prova de posse antes de emitir certificado, e renovar automaticamente antes do vencimento. (RF-31)

**Segredos**

- **FR-040**: When um segredo é salvo, the system MUST guardá-lo cifrado, versionado e com escopo, e nunca em claro no banco do painel nem em imagens. (RF-40, RNF-06)
- **FR-041**: When uma release é publicada, the system MUST entregar à VM só os segredos daquela release, como arquivo, vinculados à versão usada.
- **FR-042**: When a plataforma gera os próprios logs (painel, agente, CLI), the system MUST redigir valores de segredo que apareçam neles. Logs de aplicações dos clientes são responsabilidade de cada aplicação e não são redigidos pela plataforma. (RF-40, ADR-034)

**Dados**

- **FR-050**: When um usuário adiciona um banco gerenciado a um ambiente, the system MUST criar uma instância isolada daquele ambiente e entregar a string de conexão como segredo. O banco é opcional. (RF-42)
- **FR-051**: When um banco gerenciado existe fora de preview, the system MUST manter backup contínuo cifrado no storage da organização com perda máxima de 5 min. (RF-43, RNF-12)
- **FR-052**: When um restore é pedido, the system MUST restaurar para o momento escolhido em instância nova e só trocar após confirmação.
- **FR-053**: When uma organização conecta um storage S3 compatível, the system MUST validar gravação, leitura, listagem e exclusão, informar se há Object Lock e gerar a política de acesso mínima. (RF-49)
- **FR-054**: When alguém cria banco fora de preview sem storage válido, the system MUST recusar com orientação.
- **FR-055**: When o último backup passa do RPO ou o storage fica inacessível, the system MUST alertar o dono do projeto.

**VMs**

- **FR-060**: When uma VM usa um token de registro, the system MUST aceitá-lo uma única vez e emitir para a VM uma identidade de curta duração (24 h), revogável na hora. (RF-50, RNF-03)
- **FR-061**: When a VM inicia, the system MUST verificar que roda a imagem de SO esperada e sinalizar desvio. (RF-51)
- **FR-062**: When um administrador age sobre uma VM (cordon, drain, manutenção, descomissionar), the system MUST aplicar a ação preservando réplicas suficientes para o tráfego. (RF-57)
- **FR-063**: When o painel envia instruções a uma VM, the system MUST aceitar só operações de uma lista fechada e tipada; nenhuma entrada de usuário vira comando de shell. (RNF-01, RNF-02, RNF-05)
- **FR-064**: When o painel está fora, the system MUST manter réplicas rodando e religá-las após reinício da VM com a última release e os segredos selados localmente. (RNF-11, RNF-14)

**Experiência**

- **FR-070**: When um usuário usa a CLI `scalia` ou a API, the system MUST oferecer todas as ações desta spec por elas; login da CLI por fluxo de dispositivo OIDC com 2FA; automação por token de API. Interface web fica para a próxima etapa. (RF-61 antecipado; RF-60 adiado)
- **FR-071**: When um usuário acompanha os logs de um serviço, the system MUST mostrá-los ao vivo, filtráveis por release e réplica, só para quem tem acesso ao projeto, com buffer limitado e aviso quando linhas antigas forem descartadas. Não há histórico de logs de aplicações. Métricas por réplica são mostradas ao vivo com histórico de 30 dias. (RF-62, ADR-034)
- **FR-072**: When uma operação falha, the system MUST mostrar a causa e uma correção sugerida. (RF-65)
- **FR-074**: When qualquer ação altera estado, revela segredo ou é negada, the system MUST registrá-la na trilha de auditoria (quem, o quê, quando, resultado).

### Key Entities

- **Organização**: dona de projetos, membros, conexões de storage e chave de assinatura aceita.
- **Projeto**: agrupa ambientes; tem membros com papéis.
- **Ambiente**: `prod`, `staging` etc.; tem rede isolada, subdomínio e segredos próprios.
- **Serviço**: unidade publicada; tem imagem, porta, health check, classe de recurso e número de réplicas.
- **Release**: versão imutável de um serviço (digest da imagem + versões dos segredos + configuração); retida para rollback.
- **Réplica**: instância de uma release numa VM.
- **Segredo**: valor cifrado com escopo e versões.
- **Banco gerenciado**: instância opcional de um ambiente, com política de backup e histórico de restores.
- **Conexão de storage**: destino S3 da organização, com estado de validação.
- **VM**: servidor registrado com papel, capacidades, identidade, estado e imagem do SO.
- **Domínio**: subdomínio automático ou domínio próprio, com estado de verificação e certificado.
- **Operação**: ação longa (deploy, restore, drain) com passos e estado retomável.
- **Evento de auditoria**: registro imutável de ação.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: 3 apps internos publicados ponta a ponta (imagem → URL com TLS) por desenvolvedores sem ajuda do time de plataforma.
- **SC-002**: com o painel desligado por 24 h, 0 requisições com erro atribuível à ausência do painel nos 3 apps.
- **SC-003**: VM reiniciada com o painel fora volta a servir os apps em até 5 min, sem intervenção.
- **SC-004**: restore para um momento escolhido testado com sucesso, com perda de dados ≤ 5 min.
- **SC-005**: deploy com imagem pronta troca o tráfego em até 60 s (p50). (RNF-20)
- **SC-006**: 100% das releases com health check falho mantêm a release anterior servindo.
- **SC-007**: 0 conexões bem-sucedidas no teste de isolamento entre projetos, para metadados da nuvem e para VMs da plataforma.
- **SC-008**: 100% das imagens sem assinatura válida recusadas no teste.
- **SC-009**: logs aparecem na CLI em até 5 s e o stream acompanha 1.000 linhas por segundo sem perder linhas. (RNF-22 completo volta com a interface web)
- **SC-010**: painel disponível 99,5% no mês. (RNF-11, post-release)
- **SC-011**: 0 valores de segredo legíveis numa cópia do banco do painel e nos logs do teste de redação.

## Assumptions

- Usuários do MVP são times internos de uma única organização; multi-organização comercial fica para depois.
- Idioma do produto (CLI, API, mensagens de erro, logs e documentação para usuários) é inglês nesta fase. Suporte a outros idiomas fica para depois, sem mudar os requisitos.
- A organização já tem um provedor OIDC para SSO.
- Imagens são construídas e assinadas pelo CI da organização; build pela plataforma é da fase 3.
- Há pelo menos 2 VMs de app, 2 VMs de controle e 1 VM testemunha, com acesso de saída à internet.
- O domínio base da plataforma está num provedor de DNS que permite registro wildcard.
- A organização tem um storage S3 compatível próprio.
- Retenção padrão: 10 releases por serviço, sem histórico de logs de aplicações (ao vivo apenas), 30 dias de métricas, 1 ano de auditoria.
- Postgres sem réplica no MVP; réplicas com failover automático entram na fase 2.

## Interfaces

| Kind    | Name                                                | Frame (UI) / behavior summary                                          | States or errors to cover                                            | Breaking? |
| ------- | --------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- | --------- |
| command | `scalia login` / `logout`                             | fluxo de dispositivo OIDC com 2FA; token local                         | código expirado, sem acesso, 2FA ausente                             | no        |
| command | `scalia org` / `project` / `env` / `member` / `token` | hierarquia, papéis, tokens de API                                      | sem permissão, slug em uso, último owner                             | no        |
| command | `scalia deploy` / `rollback` / `releases` / `status`  | publicar por digest, acompanhar fases, voltar release                  | imagem sem assinatura, sem capacidade, health check falho com causa  | no        |
| command | `scalia logs` / `metrics`                             | stream ao vivo com filtros por release e réplica                       | sem dados, alto volume, desconectado, sem permissão                  | no        |
| command | `scalia secret`                                       | criar, versionar, revelar                                              | revelar sem 2FA recente, nome inválido                               | no        |
| command | `scalia storage` / `db` / `restore`                   | conectar S3, criar banco, restaurar e confirmar                        | sem storage, teste falhou, fora da retenção                          | no        |
| command | `scalia vm`                                           | token de registro, listar, cordon, drain, manutenção, descomissionar   | sem contato, desvio de imagem, drain bloqueado                       | no        |
| command | `scalia domain`                                       | associar, mostrar TXT, estado do certificado                           | aguardando verificação, domínio em uso                               | no        |
| command | `scalia audit`                                        | consultar e exportar eventos                                           | filtro sem resultado                                                 | no        |
| API     | API do painel                                       | mesmas ações da CLI, por token de API                                  | não autenticado, fora do escopo, expirado, não encontrado, conflito  | no (v1)   |
| API     | Protocolo agente ↔ painel                           | conexão iniciada pela VM; estado desejado e lista fechada de operações | reconexão, versão anterior do agente, operação desconhecida recusada | no (v1)   |

## Personal Data

- Nome e e-mail do usuário: identificação e auditoria; banco do painel; enquanto a conta existir; visível a admins da organização.
- Identificador SSO: vínculo com o provedor; banco do painel; enquanto a conta existir; não exibido.
- IP e user-agent em eventos de auditoria: rastreabilidade de segurança; trilha de auditoria; 1 ano; admins e responsáveis por segurança.
- Dados pessoais dentro dos apps e bancos dos clientes: a plataforma armazena sem ler (backups cifrados no storage da organização); retenção definida pela organização.

## Business Rules

```mermaid
flowchart TD
  A[Pedido de deploy] --> B{Imagem por digest e assinada? FR-010}
  B -- não --> R1[Recusa com causa FR-010/FR-072]
  B -- sim --> C{Usuário tem papel deployer+? FR-003}
  C -- não --> R2[Nega e audita FR-003/FR-074]
  C -- sim --> D{Capacidade disponível?}
  D -- não --> P[Pendente com recurso faltante FR-072]
  D -- sim --> E[Cria réplicas da nova release FR-011]
  E --> F{Health check ok no prazo? FR-011}
  F -- não --> G[Mantém release anterior, marca falha FR-011]
  F -- sim --> H[Move tráfego, remove réplicas antigas FR-011]

  S[Criar banco] --> T{Ambiente é preview?}
  T -- sim --> U[Cria sem backup FR-050]
  T -- não --> V{Storage válido? FR-054}
  V -- não --> W[Recusa com orientação FR-054]
  V -- sim --> X[Cria com backup contínuo FR-050/FR-051]
```

## Out of Scope

- Internacionalização (tradução de CLI, API, mensagens de erro e documentação): adiada; o produto sai só em inglês.
- Interface web (painel) e suas proteções de navegador (CSP, cookies `HttpOnly`/`SameSite=Strict`, CSRF, RNF-07): próxima etapa, registrado em `docs/debt.md`.

- Build a partir do código (git push, Dockerfile) e detecção zero-config (fase 3).
- Importação de Compose, previews por PR, CLI, MCP (fase 3).
- Níveis `microvm` e `dedicated`, autoscaling, anti-afinidade entre várias VMs (fase 4).
- Cloudflare Tunnel, Access e integração de DNS com Cloudflare (fase 2).
- Postgres com réplicas e failover automático; teste semanal automático de restore (fases 2 e 3).
- Scans de postura, nota de segurança e ondas de patch do SO (fase 2).
- Pools por organização, cotas, secret manager externo, conexão entre projetos (fase 2).
- Banco externo em rede privada do cliente (adiado).
- Outros bancos gerenciados (fase 4) e épico comercial (futuro).
