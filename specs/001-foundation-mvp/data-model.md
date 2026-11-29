# Data Model: Fundação do Scalia (Fase 1)

Persistência no Postgres do painel, exceto onde indicado. Migrations reversíveis (cada `up` com `down`). Todas as tabelas têm `id` (UUID v7), `created_at`, `updated_at`.

## Entidades

| Entidade          | Campos principais                                                                                                                                                            | Relações                                   | Validação                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------- |
| Organization      | `name`, `slug`, `signing_public_keys[]`                                                                                                                                      | 1-N Project, Member, StorageConnection, Vm | slug único, `[a-z0-9-]{3,40}`                                 |
| User              | `email`, `name`, `oidc_subject`                                                                                                                                              | N-N Organization via Member                | `oidc_subject` único                                          |
| Member            | `user_id`, `scope_type` (org/project), `scope_id`, `role`                                                                                                                    | —                                          | role ∈ owner, admin, deployer, viewer, secret-reader (FR-003) |
| ApiToken          | `name`, `hash`, `scope_type`, `scope_id`, `role`, `expires_at`, `revoked_at`                                                                                                 | User                                       | só o hash é guardado; expiração obrigatória (FR-004)          |
| Project           | `org_id`, `name`, `slug`                                                                                                                                                     | 1-N Environment                            | slug único na org                                             |
| Environment       | `project_id`, `name`, `kind` (standard/preview), `subnet_alloc`                                                                                                              | 1-N Service, Secret, ManagedDatabase       | nome único no projeto                                         |
| Service           | `env_id`, `name`, `port`, `health_check` {path, interval, timeout, threshold}, `resource_class`, `replicas`, `isolation` (=sandbox), `exposed`                               | 1-N Release, Domain                        | replicas ≥ 1; porta 1–65535                                   |
| Release           | `service_id`, `number`, `image_digest`, `secret_versions` {name→version}, `config_snapshot`, `status`                                                                        | 1-N Replica                                | digest `sha256:…` obrigatório (FR-010); imutável              |
| Replica           | `release_id`, `vm_id`, `ip`, `status`                                                                                                                                        | —                                          | IP do `/27` do (projeto, ambiente) na VM                      |
| Secret            | `scope_type`, `scope_id`, `name`                                                                                                                                             | 1-N SecretVersion                          | nome `[A-Z_][A-Z0-9_]*`                                       |
| SecretVersion     | `secret_id`, `version`, `ciphertext`, `nonce`, `dek_version`                                                                                                                 | —                                          | imutável; nunca texto claro (FR-040)                          |
| ProjectKey (DEK)  | `project_id`, `version`, `wrapped_dek`, `kek_version`                                                                                                                        | —                                          | KEK fora do banco (ADR-019)                                   |
| StorageConnection | `org_id`, `name`, `endpoint`, `bucket`, `region`, `prefix`, `credential_secret_id`, `object_lock`, `last_validated_at`, `status`                                             | usada por ManagedDatabase                  | não removível em uso (FR-053)                                 |
| ManagedDatabase   | `env_id`, `version`, `size_class`, `storage_connection_id`, `vm_id`, `status`, `last_backup_at`, `wal_lag_s`                                                                 | 1-N RestoreJob                             | storage obrigatório fora de preview (FR-054)                  |
| Vm                | `org_id`, `name`, `roles[]`, `capabilities` {kvm, vtpm, cpus, memoryMb, diskMb}, `wg_ip`, `replica_block`, `os_digest`, `expected_os_digest`, `state`, `last_seen_at`, `cert_serial` | 1-N Replica                                | estado ∈ ver abaixo                                           |
| RegistrationToken | `org_id`, `hash`, `expires_at`, `used_at`                                                                                                                                    | —                                          | uso único (FR-060)                                            |
| Domain            | `service_id`, `host`, `kind` (auto/custom), `verification_token`, `verified_at`, `cert_expires_at`, `status`                                                                 | —                                          | host único global                                             |
| Operation         | `kind` (deploy/rollback/restore/drain/decommission/cert), `target_id`, `phase`, `step`, `idempotency_key`, `deadline`, `error`                                               | —                                          | `idempotency_key` único (FR-014)                              |
| AuditEvent        | `actor`, `action`, `target`, `result`, `ip`, `user_agent`, `at`, `prev_hash`                                                                                                 | —                                          | só inserção; cadeia de hash                                   |

## Transições de estado

- **Release.status**: `pending → deploying → live → superseded`; `deploying → failed` (health check, FR-011).
- **Operation(deploy).phase**: `pending → scaling_new → health_wait → shifting_traffic → done`; qualquer falha → `rolling_back → rolled_back` (D7).
- **Vm.state**: `registering → ready ⇄ cordoned → draining → maintenance | decommissioned`; `ready → unreachable` após 60 s sem contato; `drift` se `os_digest ≠ expected_os_digest` (FR-061).
- **Domain.status**: `pending_verification → verified → issuing → active`; `active → renewing → active | renewal_failed` (FR-031); `renewal_failed → renewing` (nova tentativa diária) e `renewing → renewing` (renovação interrompida por queda é refeita).
- **RestoreJob**: `pending → restoring → validating → awaiting_confirmation → switched | discarded` (FR-052).

## Dados locais na VM (não no painel)

- Último estado desejado e releases em execução; segredos cifrados selados (vTPM ou LUKS); certificados TLS das bordas. Permitem religar sem o painel (FR-064).

## Dados pessoais

- `User.email`, `User.name`, `User.oidc_subject`: enquanto a conta existir.
- `AuditEvent.ip`, `AuditEvent.user_agent`: 1 ano, depois exportado e apagado.

## Classes de recurso (decisão do projeto)

Nomes: `nano`, `micro`, `small`, `medium`, `large`, `custom`. Tamanhos alinhados à tabela de tiers do Openship (packages/core/src/resources.ts), com piso de 0,25 vCPU e 128 MiB: nano 0,25 vCPU / 128 MiB; micro 0,25 / 256 MiB; small 0,5 / 512 MiB (padrão quando omitido); medium 1 / 1024 MiB; large 4 / 8192 MiB (topo do Openship). Ainda não medidos nas nossas VMs. Custom: 100 a 4000 millicores e 128 a 8192 MiB, informados pelo usuário. Valores fora dos limites são recusados.
