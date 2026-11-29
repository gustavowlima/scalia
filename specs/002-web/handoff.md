# Passagem: front web da Scalia

Data: 2026-11-27. Documento para a sessão que vai construir a interface web.

## Objetivo

Construir o front web (SPA) da Scalia: dashboard, projetos, ambientes, serviços, servidores (VMs e pools), configurações, segredos, storage, bancos, domínios, registries, auditoria e chaves de API. O front é o segundo cliente do mesmo `PanelRpc` que a CLI usa.

## Estado atual do repositório

- Branch: `feat/foundation-mvp`, com 7 commits. A árvore de trabalho estava limpa antes deste documento.
- Não existe `apps/web`. O front ainda não foi criado.
- `apps/api`: servidor HTTP com `/health`, `/rpc` (PanelRpc, 46 procedimentos) e `/api/auth` (Better Auth). Handlers com autorização por procedimento; dados em Postgres quando `SCALIA_DB_URL` está definida, senão em memória.
- `apps/cli`: comandos `scalia` ligados ao RPC para 20 dos 46 procedimentos. Os demais respondem "não oferecido pelo painel".
- `packages/contracts`: `PanelRpc` e erros tipados (`Unauthenticated`, `Forbidden`, `NotFound`, `Conflict`, `ValidationError`, `DuplicateRequest`), todos com `cause` e `fix`.
- `packages/domain`: máquinas de estado (release, deploy, VM, domínio, restore) e regras de campos.

## Documentos que a sessão precisa ler, nesta ordem

1. `specs/002-web/screens.md`: mapa das 31 telas, estados de cada uma, navegação, lacunas (G-01 a G-32) e decisões em aberto (D-1 a D-14).
2. `PRD — PaaS seguro self-hosted.md`: personas, jornadas, RF e RNF. RNF-07 traz as proteções de navegador.
3. `ADRs — PaaS seguro self-hosted.md`: principalmente ADR-017 (stack do front: React 19, Tailwind, TanStack Router, Vite, Effect RPC, SPA), ADR-036 (Better Auth) e ADR-035 (registries).
4. `specs/001-foundation-mvp/spec.md` e `specs/001-foundation-mvp/data-model.md`.
5. `docs/debt.md`: itens adiados da interface web e das proteções de navegador.

## Decisões que travam o front (perguntar ao usuário antes de desenhar)

- **D-1, fonte de design:** o repositório não tem `DESIGN.md`, `.pen` nem frames. Sem essa decisão, cada tela inventa o próprio estilo.
- **D-2, entrada da web:** o PRD põe a web no MVP; a spec 001 a adiou. Confirmar em qual fase ela entra.
- **D-7, autenticação do SPA:** como a sessão do Better Auth (cookie `HttpOnly`, `SameSite=Strict`) vale também para o RPC por WebSocket.
- **D-5, papéis:** a matriz de papéis ainda não cobre criar projeto, editar serviço, membros de projeto, tokens e restauração.

As outras decisões (D-3, D-4, D-6, D-8 a D-14) estão em `screens.md`, seção 5.

## Regras do projeto (AGENTS.md)

- **Feature nova:** rodar `speckit.specify` antes de planejar. Não planejar nem codar antes da spec aprovada. Commit de feature só com aprovação.
- **Bibliotecas e APIs:** antes de escrever código com uma biblioteca, consultar a documentação atual pelo Context7. Para Effect, a versão é 4.x (`/websites/effect_website_v4`). Vários módulos são `unstable`.
- **Versões:** conferir a última versão no npm antes de fixar uma dependência. Fixar versão exata.
- **Imports:** dentro de um pacote, alias `@/` (ex.: `from "@/screens/login"`), nunca `../`. Entre pacotes, `@scalia/...`. Sem extensão de arquivo no import.
- **APIs do Bun antes das do Node** (`Bun.file`, `Bun.env`, `Bun.CryptoHasher`). Serviços `FileSystem` e `Path` do Effect quando o código roda no servidor.
- **Biome:** `biome ci .` precisa passar. Sem `any`, sem `console`, sem `!`, `import type` para tipos.
- **Commits em inglês**, assunto e corpo, com o trailer `Claude-Session`. Não commitar sem pedido.
- **Não mexer** em `apps/api`, `apps/agent`, `packages/` sem pedido explícito. O front consome o contrato; mudanças no contrato passam pela spec.
- **Não criar `.env`** nem gravar segredos no repositório. A URL da API vem de variável de ambiente.

## Requisitos de navegador (RNF-07), valem para toda tela

- CSP estrita (sem `unsafe-inline` em script).
- Cookies de sessão com `HttpOnly` e `SameSite=Strict`.
- Proteção contra CSRF nas mutações.
- Nenhum token de API ou segredo no `localStorage` nem na URL.
- Logs de tela sem dados sensíveis.

## Primeiro passo sugerido

1. Ler os documentos acima.
2. Perguntar ao usuário as decisões D-1, D-2, D-5 e D-7 (uma pergunta por vez, com a recomendação).
3. Rodar `speckit.specify` para o front, com as telas da fase 1 (18 telas) como primeiro recorte.
4. Esperar a aprovação da spec. Só depois planejar e implementar.

## Verificação

- `bun run typecheck`
- `bunx biome ci .`
- `bun test`

Banco de teste local, se precisar: `postgresql://scalia@127.0.0.1:55432/scalia_test` (sem senha). Não rodar contra banco que não termine em `_test`.
