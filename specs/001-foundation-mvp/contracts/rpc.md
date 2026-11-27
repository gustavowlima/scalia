# Contratos RPC (Fase 1)

Contratos definidos como Effect `RpcGroup` em `packages/contracts`, com Schemas de entrada, saída e erros. Este arquivo lista os procedimentos; os Schemas no código são a fonte da verdade. Versão `v1`. Mudança incompatível exige novo procedimento ou nova versão do grupo; o painel aceita a versão N-1 do agente (RNF-33).

Erros comuns a todo procedimento do painel: `Unauthenticated`, `Forbidden` (auditado), `NotFound`, `Conflict`, `ValidationError` (campo + motivo), `DuplicateRequest` (retorna o resultado original). Todo erro tem `cause` e `fix` legíveis (FR-072). Toda mutação aceita `idempotencyKey` (FR-014).

## PanelRpc (SPA e tokens de API)

| Procedimento                                                                     | Entrada                                      | Saída                          | Erros específicos                                  | FRs            |
| -------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------ | -------------------------------------------------- | -------------- |
| `org.get`, `project.list/create`, `env.list/create`, `service.get/create/update` | ids, nomes, config                           | entidade                       | `SlugTaken`                                        | FR-001         |
| `member.set`, `member.remove`                                                    | scope, user, role                            | Member                         | `LastOwner`                                        | FR-003         |
| `apiToken.create/revoke`                                                         | scope, role, expiresAt                       | token (só na criação)          | `ExpiryRequired`                                   | FR-004         |
| `deploy.start`                                                                   | serviceId, imageDigest                       | Operation                      | `ImageNotDigest`, `SignatureInvalid`, `NoCapacity` | FR-010, FR-011 |
| `release.list`, `deploy.rollback`                                                | serviceId, releaseNumber                     | Operation                      | `ReleaseNotRetained`                               | FR-012         |
| `operation.watch` (stream)                                                       | operationId                                  | fases                          | —                                                  | FR-013         |
| `secret.list/set/delete`, `secret.reveal`                                        | scope, name, value                           | metadados (valor só no reveal) | `RecentMfaRequired`                                | FR-040, FR-041 |
| `storage.connect/validate/list/remove`                                           | endpoint, bucket, credencial                 | conexão + resultado do teste   | `StorageTestFailed`, `InUse`                       | FR-053         |
| `database.create/get/delete`                                                     | envId, versão, classe, storageId             | ManagedDatabase                | `StorageRequired`                                  | FR-050, FR-054 |
| `database.restore`, `restore.confirm/discard`                                    | dbId, pointInTime                            | RestoreJob                     | `OutsideRetention`                                 | FR-052         |
| `vm.list/get`, `vm.cordon/uncordon/drain/maintenance/decommission`               | vmId                                         | Vm / Operation                 | `DrainWouldBreakAvailability`                      | FR-062         |
| `vm.createRegistrationToken`                                                     | roles, expiresAt                             | token (uma vez)                | —                                                  | FR-060         |
| `domain.add/verify/remove`                                                       | serviceId, host                              | Domain + TXT esperado          | `HostTaken`, `NotVerified`                         | FR-030, FR-031 |
| `logs.tail` (stream), `logs.query`                                               | serviceId, filtros (release, réplica, desde) | linhas                         | `RateLimited`                                      | FR-071         |
| `metrics.query`                                                                  | serviceId, série, janela                     | pontos                         | —                                                  | FR-071         |
| `audit.query/export`                                                             | filtros                                      | eventos                        | —                                                  | FR-074         |

## AgentRpc (agente → painel, mTLS)

Conexão sempre iniciada pelo agente (`agent-net`). O painel nunca envia comandos: só estado desejado e operações da lista fechada.

| Procedimento                       | Direção                     | Conteúdo                                                                                                                                                                                                   | FRs                    |
| ---------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `agent.register`                   | VM → painel                 | token de uso único, CSR, capacidades, `os_digest`                                                                                                                                                          | FR-060                 |
| `agent.renewCert`                  | VM → painel                 | CSR                                                                                                                                                                                                        | FR-060                 |
| `agent.sync` (stream bidirecional) | ambos                       | painel → VM: estado desejado versionado (réplicas, rede, conjuntos nftables, DNS, rotas do Caddy, certificados e segredos cifrados para a VM); VM → painel: estado real, eventos numerados, ack por versão | FR-063, FR-064, FR-013 |
| `agent.operation`                  | painel → VM, dentro do sync | só da lista fechada: `drain`, `db.create`, `db.restore`, `db.backupCheck`, `decommissionWipe`                                                                                                              | FR-062, FR-052, FR-063 |
| `agent.report`                     | VM → painel                 | métricas de saúde, desvio de imagem do SO, resultado de verificação de assinatura                                                                                                                          | FR-061, FR-010         |

Regras do agente: rejeita operação desconhecida; rejeita imagem sem assinatura válida da organização; aplica estado desejado só se a versão for maior que a atual; numeração de eventos permite retomada após reconexão (D3).
