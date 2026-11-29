# Specification Quality Checklist: Firewall por VM aplicado pelo painel

**Purpose**: validar a spec antes do plano
**Created**: 2026-11-29
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] Sem detalhes de implementação além dos nomes do contrato existente (`nftables.apply`)
- [x] Foco no isolamento e na visibilidade da falha
- [x] Seções obrigatórias preenchidas

## Requirement Completeness

- [x] Nenhum [NEEDS CLARIFICATION] restante
- [x] Requisitos testáveis (FR-001 a FR-007 no formato "When ..., the system MUST ...")
- [x] Critérios de sucesso mensuráveis (SC-001 a SC-004; SC-005 marcado post-release)
- [x] Casos de borda listados
- [x] Escopo delimitado em Out of Scope
- [x] Premissas listadas em Assumptions

## Feature Readiness

- [x] Cada FR tem critério de aceitação nas User Stories
- [x] Fluxos principais cobertos (publicação, mudança, falha)

## Gate

- [x] `beyond ai check spec`: conteúdo silencioso; único aviso é "not approved"
- [ ] Status Approved: pendente, depende de aprovação do time
