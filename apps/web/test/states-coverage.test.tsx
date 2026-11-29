import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import {
  type ServerDetailProps,
  ServerDetailView,
} from "@/features/servers/detail/server-detail-view";
import { renderInRouter } from "./router";

// SC-002, coverage index (T052): every state that specs/002-web/screens.md §3.2 lists for a screen, mapped to the test
// that renders it. `test` is a fragment of that test's title; `open` names the missing seam or data source (the same
// reasons as specs/002-web/coverage.md and the T052 line). The index test below fails when a mapped title is gone.

type Row = { readonly screen: string; readonly state: string } & (
  | { readonly test: string; readonly open?: undefined }
  | { readonly open: string; readonly test?: undefined }
);

const COVERAGE: ReadonlyArray<Row> = [
  { screen: "S01 Entrar", state: "carregando", test: "S01 sign-in while pending" },
  { screen: "S01 Entrar", state: "SSO recusado", test: "S01 sign-in with SSO refused" },
  { screen: "S01 Entrar", state: "credencial recusada", test: "S01 sign-in refused" },
  { screen: "S01 Entrar", state: "2FA pendente", test: "S01 two-factor pending" },
  { screen: "S01 Entrar", state: "2FA ausente", test: "S01 two-factor missing" },
  { screen: "S01 Entrar", state: "código expirado", test: "S01 code expired" },
  { screen: "S02 Dispositivo", state: "código expirado", test: "S02 device code expired" },
  { screen: "S02 Dispositivo", state: "código inválido", test: "S02 device code invalid" },
  {
    screen: "S02 Dispositivo",
    state: "sem acesso à organização",
    open: "no API source: the device approval checks the code only (coverage.md S02, G-7)",
  },
  {
    screen: "S02 Dispositivo",
    state: "2FA ausente",
    open: "the device page has no 2FA check of its own: the session guard sends the person to login (not a screen state)",
  },
  { screen: "S02 Dispositivo", state: "sucesso", test: "S02 device approval" },
  { screen: "S02 Dispositivo", state: "pendente", test: "S02 device pending approval" },
  { screen: "S02 Dispositivo", state: "CLI conectada", test: "S02 CLI connected" },
  {
    screen: "S03 Conta e segurança",
    state: "2FA não configurado",
    test: "S03 two-factor not set up",
  },
  { screen: "S03 Conta e segurança", state: "falha ao ativar", test: "S03 set-up failed" },
  { screen: "S03 Conta e segurança", state: "sessão atual", test: "S03 sessions" },
  { screen: "S04 Projetos", state: "vazio", test: "S04 projects empty" },
  { screen: "S04 Projetos", state: "sem papel", test: "S04 projects with no role" },
  { screen: "S04 Projetos", state: "SlugTaken", test: "S04 slug taken" },
  { screen: "S04 Projetos", state: "slug inválido", test: "S04 invalid slug" },
  { screen: "S05 Ambientes", state: "vazio", test: "S05 environments empty" },
  {
    screen: "S05 Ambientes",
    state: "nome repetido",
    open: "CreateEnvironment is not exported and its error comes from rpcMutation: no injectable seam (T052)",
  },
  { screen: "S06 Serviços", state: "vazio", test: "S06 services empty" },
  { screen: "S06 Serviços", state: "porta fora de 1 a 65535", test: "S06 port outside" },
  { screen: "S06 Serviços", state: "réplicas abaixo de 1", test: "S06 replicas below 1" },
  { screen: "S06 Serviços", state: "classe custom fora dos limites", test: "S06 custom class" },
  { screen: "S07 Serviço", state: "sem release", test: "S07 no release yet" },
  { screen: "S07 Serviço", state: "tag em vez de digest", test: "S07 tag instead of digest" },
  {
    screen: "S07 Serviço",
    state: "assinatura inválida ou sem capacidade",
    test: "S07 signature invalid or no capacity",
  },
  { screen: "S07 Serviço", state: "convergindo", test: "S07 converging" },
  { screen: "S07 Serviço", state: "concluído", test: "S07 done" },
  { screen: "S07 Serviço", state: "health check falhou", test: "S07 failed health check" },
  { screen: "S07 Serviço", state: "deploy concorrente", test: "S07 deploy running" },
  { screen: "S08 Releases", state: "não retida", test: "S08 release not retained" },
  { screen: "S08 Releases", state: "rolling back", test: "S08 rolling back" },
  {
    screen: "S08 Releases",
    state: "vazio",
    open: "T052 does not list it; the list has no empty test yet (coverage.md S08)",
  },
  { screen: "S09 Logs", state: "vazio (logs)", test: "S09 logs empty" },
  { screen: "S09 Logs", state: "RateLimited", test: "S09 logs rate limited" },
  { screen: "S09 Logs", state: "não encontrado", test: "S09 logs not found" },
  {
    screen: "S09 Logs",
    state: "reconectando",
    open: "set by the live stream inside LiveLines: no injectable seam (T052 S09)",
  },
  {
    screen: "S09 Logs",
    state: "vazio (métricas)",
    open: "metrics.query answers NotImplemented: no metrics store (A-12)",
  },
  { screen: "S10 Domínios", state: "só o subdomínio", test: "S10 only the automatic subdomain" },
  { screen: "S10 Domínios", state: "estados do domínio", test: "S10 domain states" },
  { screen: "S10 Domínios", state: "NotVerified", test: "S10 TXT not published" },
  { screen: "S10 Domínios", state: "HostTaken", test: "S10 host already used" },
  { screen: "S10 Domínios", state: "alerta de 21 dias", test: "S10 renewal alert" },
  { screen: "S11 Segredos", state: "vazio", test: "S11 secrets empty" },
  { screen: "S11 Segredos", state: "nome inválido", test: "S11 secret name invalid" },
  { screen: "S11 Segredos", state: "só metadados", test: "S11 secrets: the list" },
  { screen: "S12 Armazenamento", state: "vazio", test: "S12 storage empty" },
  { screen: "S12 Armazenamento", state: "teste falhou", test: "S12 storage test failed" },
  { screen: "S12 Armazenamento", state: "sem Object Lock", test: "S12 bucket without Object Lock" },
  { screen: "S12 Armazenamento", state: "InUse", test: "S12 bucket in use" },
  {
    screen: "S13 Banco",
    state: "vazio",
    open: "no database list procedure (G-03): the page has no empty state to show",
  },
  { screen: "S13 Banco", state: "StorageRequired", test: "S13 database without backup storage" },
  {
    screen: "S13 Banco",
    state: "preview sem backup",
    open: "DatabaseDrawer receives no environment kind (T052 S13)",
  },
  {
    screen: "S13 Banco",
    state: "storage inacessível",
    open: "DatabaseSummary has no storage health field (T052 S13)",
  },
  { screen: "S14 Restauração", state: "aguardando confirmação", test: "S14 restore awaiting" },
  { screen: "S14 Restauração", state: "retomando", test: "S14 restore still running" },
  { screen: "S14 Restauração", state: "OutsideRetention", test: "S14 outside retention" },
  { screen: "S15 Servidores", state: "vazio", test: "S15 servers empty" },
  {
    screen: "S15 Servidores",
    state: "token mostrado uma vez",
    test: "S15 registration token and S18 API token",
  },
  { screen: "S15 Servidores", state: "estados", test: "S15 server states" },
  {
    screen: "S15 Servidores",
    state: "sem contato por 60 s",
    test: "a server with no contact for more than 60 s",
  },
  {
    screen: "S16 Servidor",
    state: "drain bloqueado",
    test: "S16 drain that would break availability",
  },
  {
    screen: "S16 Servidor",
    state: "drain bloqueado (aba Serviços e barra de ação)",
    test: "a server whose services cannot move says so on Overview",
  },
  { screen: "S16 Servidor", state: "desvio de imagem", test: "S16 image drift" },
  { screen: "S16 Servidor", state: "descomissionar", test: "S16 decommission" },
  { screen: "S17 Membros", state: "LastOwner", test: "S17 last owner" },
  { screen: "S17 Membros", state: "pessoa não encontrada", test: "S17 member not found" },
  { screen: "S17 Membros", state: "papel inválido", test: "S17 invalid role" },
  { screen: "S18 Tokens", state: "vazio", test: "S18 tokens empty" },
  { screen: "S18 Tokens", state: "expirado ou revogado", test: "S18 token expired" },
  { screen: "S18 Tokens", state: "ExpiryRequired", test: "S18 expiry required" },
  { screen: "Dashboard", state: "sem projetos", test: "Dashboard with no project" },
  { screen: "Dashboard", state: "sem deploys", test: "Dashboard without deploys" },
  { screen: "Dashboard", state: "falha", test: "Dashboard with a failed deploy" },
  { screen: "Activity", state: "negação marcada", test: "Activity denied event" },
  {
    screen: "Activity",
    state: "vazio",
    open: "the default period 7d puts the current time into the query key (coverage.md)",
  },
  {
    screen: "Activity",
    state: "sem resultado do filtro",
    open: "same as Activity empty: the period key changes on every render (coverage.md)",
  },
  {
    screen: "Novo projeto",
    state: "ImageNotDigest",
    test: "S07 image not a digest, from the new project flow",
  },
  {
    screen: "Novo projeto",
    state: "pendência bloqueia Deploy",
    test: "New project with a required item",
  },
  {
    screen: "Novo projeto",
    state: "deploy falho",
    open: "DeployStep shows only live or deploying, no rollback state (T052)",
  },
  { screen: "Drawer do serviço", state: "aba com pendência", test: "Deploy in progress" },
  { screen: "Drawer do serviço", state: "campo inválido", test: "S06 port outside" },
  {
    screen: "Drawer do banco",
    state: "preview sem backup",
    open: "DatabaseDrawer receives no environment kind (T052 S13)",
  },
  {
    screen: "Drawer do banco",
    state: "serviço sem acesso",
    open: "no UI state: the consumer list shows what the panel returns (T052)",
  },
  { screen: "Drawer de deploy", state: "em execução", test: "S07 deploy running" },
  { screen: "Drawer de deploy", state: "falha", test: "S07 failed deploy" },
];

const SOURCES = [
  "./states.test.tsx",
  "./states-screens.test.tsx",
  "./server-detail.test.tsx",
] as const;

afterEach(cleanup);

test("every state a screen lists has a test or a named open reason @002-web @SC-002", async () => {
  const titles: string[] = [];
  for (const file of SOURCES) {
    const source = await Bun.file(new URL(file, import.meta.url)).text();
    titles.push(...[...source.matchAll(/^test\("([^"]+)"/gm)].map((match) => match[1] ?? ""));
  }
  for (const row of COVERAGE) {
    if (row.open !== undefined) {
      expect(row.open.length, `${row.screen} · ${row.state}`).toBeGreaterThan(0);
      continue;
    }
    expect(
      titles.some((title) => title.includes(row.test)),
      `${row.screen} · ${row.state}: no test title contains "${row.test}"`,
    ).toBe(true);
  }
});

const serverProps = (over: Partial<ServerDetailProps> = {}): ServerDetailProps => ({
  vm: {
    id: "vm-1",
    orgId: "org-1",
    name: "vm-app-01",
    roles: ["worker"],
    state: "ready",
  },
  missing: false,
  canManage: true,
  range: "24h",
  onRange: () => {},
  metrics: {
    cpu: { kind: "loading" },
    memory: { kind: "loading" },
    io_write: { kind: "loading" },
  },
  onAct: async () => {},
  ...over,
});

// S16 Servidor, rendered in each state it can show: none of them may be a blank screen.
test("S16 server: loading, not found, refused read, services loading and empty each show their words @002-web @SC-002", async () => {
  await renderInRouter(<ServerDetailView {...serverProps({ vm: undefined })} />);
  expect(screen.getByText("Loading server…").textContent).toBeTruthy();
  cleanup();

  await renderInRouter(<ServerDetailView {...serverProps({ vm: undefined, missing: true })} />);
  expect(screen.getByText("Server not found")).toBeTruthy();
  cleanup();

  await renderInRouter(
    <ServerDetailView
      {...serverProps({
        vm: undefined,
        error: {
          tag: "Forbidden",
          cause: "You are not a member of this organization.",
          fix: "Ask an owner for access.",
        },
      })}
    />,
  );
  expect(screen.getByText(/You are not a member of this organization\./)).toBeTruthy();
  cleanup();

  await renderInRouter(<ServerDetailView {...serverProps()} />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Services" }), { button: 0 });
  expect(screen.getByText("Loading services…")).toBeTruthy();
  cleanup();

  await renderInRouter(<ServerDetailView {...serverProps({ services: [] })} />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Services" }), { button: 0 });
  expect(screen.getByText("No services on this server")).toBeTruthy();
});

test("no server state renders a blank screen: each one has visible text @002-web @SC-002", async () => {
  const states: ReadonlyArray<ServerDetailProps> = [
    serverProps(),
    serverProps({ vm: undefined, missing: true }),
    serverProps({ services: [] }),
  ];
  for (const props of states) {
    cleanup();
    await renderInRouter(<ServerDetailView {...props} />);
    expect((document.body.textContent ?? "").trim().length).toBeGreaterThan(0);
  }
});
