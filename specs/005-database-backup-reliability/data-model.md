# Data Model: Confiabilidade do backup de bancos gerenciados

Só persiste o que o painel precisa para os alertas e para a recusa do restore. O agente é sem estado (plan D6): tudo se refaz a partir do
repositório, do `pg_stat_archiver` e do log do banco.

## Tabela `managed_database` (`apps/api/src/db/schema.ts`)

Já existem e ganham escritor (hoje só há leitores): `last_backup_at` e `wal_lag_seconds`.

| Coluna | Tipo | Nulo | Origem | Uso |
|---|---|---|---|---|
| `last_backup_at` | timestamptz | sim (existe) | fim do último backup, do `pgbackrest info` | FR-007, FR-011, fecho do intervalo |
| `last_backup_type` | texto: `full`, `diff`, `incr` | sim (novo) | idem | FR-007, FR-018 (só `full` fecha o intervalo) |
| `wal_lag_seconds` | inteiro, 0 ou mais | sim (existe) | duração medida pelo agente | FR-008, FR-012 |
| `archive_failed_count` | inteiro, 0 ou mais | sim (novo) | tentativas que falharam desde o último sucesso | FR-008 (mostrado na tela e na causa do alerta) |
| `last_archived_at` | timestamptz | sim (novo) | `pg_stat_archiver` | FR-008 |
| `facts_reported_at` | timestamptz | sim (novo) | relógio do painel ao gravar um relatório | FR-013 (relatórios parados) |
| `wal_gap_from` | timestamptz | sim (novo) | horário do primeiro segmento descartado, do aviso no log | FR-016, FR-017, FR-020 |
| `wal_gap_to` | timestamptz | sim (novo) | fim do backup completo que fechou o intervalo | FR-018, FR-020 |

## Regras de gravação

- Um relatório só grava se o banco pertence à VM que o enviou (`vm_id`); a checagem é na própria instrução SQL, e zero linhas afetadas vira recusa (FR-010).
- `facts_reported_at` é o relógio do painel, nunca o do agente. O atraso chega como duração, e o horário do último backup vem do repositório: a diferença entre relógios não muda nenhum alerta.
- Um relatório sem backup (`lastBackup` nulo) não apaga `last_backup_at` já gravado.

## Intervalo de WAL descartado (estados de `wal_gap_from` e `wal_gap_to`)

| Estado | `wal_gap_from` | `wal_gap_to` | Alerta `wal_dropped` |
|---|---|---|---|
| sem descarte | nulo | nulo | não |
| aberto | horário do descarte | nulo | sim (FR-017) |
| fechado | horário do descarte | fim do backup completo seguinte | não (FR-018) |

Transições:

- sem descarte ou fechado para aberto: chega um aviso de descarte posterior ao último backup completo. Um descarte novo substitui o intervalo fechado (v1 guarda só o mais recente).
- aberto para aberto: um aviso repetido do mesmo episódio mantém o horário mais antigo; um aviso mais antigo que o último backup completo é ignorado.
- aberto para fechado: um backup completo termina depois de `wal_gap_from`; `wal_gap_to` recebe o fim desse backup.

O relatório leva `lastFullBackupAt` (fim do último backup completo): só ele fecha o intervalo, porque o último backup do relatório pode ser um incremental feito depois. Nada disso é uma coluna a mais.

Um PITR para um horário `T` é recusado quando `wal_gap_from <= T` e (`wal_gap_to` é nulo ou `T < wal_gap_to`) (FR-020).

## Migração

- Uma migração Drizzle que adiciona as seis colunas novas, todas anuláveis, sem valor padrão: linhas existentes ficam como estão e não exigem preenchimento.
- Reversível: o `down` remove as seis colunas. O teste da migração sobe, desce e sobe de novo, como o das migrações anteriores.
- Sem dados pessoais: horários, contadores e durações de um banco gerenciado.
