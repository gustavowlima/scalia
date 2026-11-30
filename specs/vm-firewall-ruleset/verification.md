# Verificação: firewall por VM aplicado pelo painel

Data: 2026-11-29. Spec: [spec.md](./spec.md). Plano: [plan.md](./plan.md). Tarefas: [tasks.md](./tasks.md).

## Testes da API

- Sem banco (`bun test` em `apps/api`): 563 passam, 0 falham (686 rodaram).
- Com banco de teste (`SCALIA_DB_URL` apontando para `scalia_test`): 653 passam, 2 falham.
  - `the newest migration goes down and back up, and the earlier tables stay` e `first administrator on an empty scratch database`: falham porque `src/db/migrations/20261128061500_replica_text_id/snapshot.json` está malformado. A pasta não está no git e é anterior a esta feature. Registrado em `docs/debt.md`.
  - Um teste de `rpc-lists` falhou numa rodada e passou na seguinte. Não foi reproduzido de forma estável.
- Suítes desta feature, com banco: `deploy-replicas.test.ts` 14 passam.

## Typecheck e lint

- `bun run typecheck` (raiz): sem erros.
- `bunx biome ci .` (raiz): 662 arquivos verificados, nenhuma correção pendente.

## Malha no VM de teste (T014)

Ruleset gerado pelo `vmRuleset` do painel, com a topologia da malha: VM A com réplica do projeto A, VM B como borda com réplica do projeto B. Duas namespaces de rede, WireGuard entre elas.

```
edge (VM B host) -> replica A :8080 declared      (expect OPEN) -> OPEN
edge (VM B host) -> replica A :9999 undeclared     (expect BLOCKED) -> BLOCKED
replica A -> replica B :8080 other project        (expect BLOCKED) -> BLOCKED
replica B -> replica A :8080 other project        (expect BLOCKED) -> BLOCKED
```

Bypass (ruleset da VM A removido, simulando VM de origem sem filtro):

```
replica A -> replica B :8080 other project        (expect BLOCKED) -> BLOCKED
replica B -> replica A :8080 other project        (expect BLOCKED) -> BLOCKED
```

A linha "edge -> replica A :9999 (VM A filter removed)" aparece como `OPEN`: o filtro removido é o da VM receptora daquela linha, então o resultado é o esperado.

Limpeza: chaves WireGuard descartáveis e arquivos de teste removidos de `/tmp` no VM. As duas namespaces restantes são do sistema. Uma ponte `scalia-35d28937` de um par real do SC-004 fica intacta.

## O que não foi verificado

- Ruleset aplicado por um agente real numa VM de produção: o VM de teste usa namespaces, não o agente com `nftables.apply`.
- Bordas alcançando réplicas pelo túnel: o painel não configura o `wg0` (dívida em `docs/debt.md`).

## SC-002 automatizado (2026-11-30)

`apps/api/test/vm-firewall-mesh.test.ts` repete a malha do T014 com o ruleset do `vmRuleset`, em namespaces de rede (só em VM de teste, `SCALIA_VM_TESTS=1`).
Na `scalia-test-vm-neb`: 1 teste, 8 asserções; sem o ruleset tudo se alcança, com ele só a borda chega à porta declarada.
