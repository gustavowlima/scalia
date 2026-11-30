# Contratos: fatos do backup

Os schemas ficam em `packages/contracts` (`agent.ts` e `agent-operations.ts`) e são importados pelo agente e pelo painel; este arquivo descreve o
que cruza a fronteira, e o código é a fonte. Nada aqui muda um contrato existente: são uma operação e um RPC novos.

## Consulta do exec: `db.backupFacts`

Uma consulta local (não uma operação: responde com dados e o painel não a envia), pedida pelo agente-net ao agente-exec (root) pelo exec socket, a cada rodada. Sem
argumento: o agente-net não sabe quais bancos existem na VM, então o agente-exec lê todos os que têm backup (os diretórios de `DATABASE_ROOT` que têm `pgbackrest.conf`; um
banco de preview não tem).

Resposta: `{ ok: true, op: "db.backupFacts", facts: DatabaseBackupFacts[], unreadable: { databaseId, cause }[] }`. `facts` leva no máximo 100. Um banco que não pôde ser lido (unidade
parada, stanza ainda não criado) vai em `unreadable` com a causa e a correção, e os outros seguem: um banco quebrado não esconde os demais.

## RPC: `agent.backupFacts` (agente para painel)

Na conexão própria do agente-net, como `agent.metrics`.

- Entrada: `{ facts: DatabaseBackupFacts[] }`, no máximo 100 por chamada.
- Saída: vazia.
- Erro: `AgentRefusal` (o mesmo de `agent.metrics`), com a causa e o `Fix:` na mesma frase, como o painel já faz.

### `DatabaseBackupFacts`

| Campo | Tipo | Regra |
|---|---|---|
| `databaseId` | id do banco | deve pertencer à VM que envia, senão `AgentRefusal` e nada é gravado (FR-010) |
| `lastBackup` | `{ type: full, diff ou incr, finishedAt }` ou nulo | `finishedAt` em UTC, do `pgbackrest info`; nulo quando o repositório ainda não tem backup |
| `lastFullBackupAt` | horário em UTC ou nulo | fim do último backup completo, que pode ser mais antigo que `lastBackup`; só ele fecha um intervalo de WAL descartado (FR-018) |
| `archive.lagSeconds` | inteiro, 0 ou mais | tempo que o segmento mais antigo aguarda envio; 0 se nenhum aguarda (FR-008) |
| `archive.failedSinceLastSuccess` | inteiro, 0 ou mais | o `failed_count` do `pg_stat_archiver` enquanto a última falha é mais nova que o último arquivamento, e 0 quando o último arquivamento é mais novo (o Postgres só guarda o total desde o último reset das estatísticas, não a contagem desde o último sucesso) |
| `archive.lastArchivedAt` | horário em UTC ou nulo | do `pg_stat_archiver` |
| `walDroppedAt` | horário em UTC ou nulo | o aviso de descarte mais recente nos últimos 30 minutos do log do banco (D6); o painel guarda o episódio, então basta o relatório vê-lo uma vez |

Um valor negativo ou fracionário, um horário que não é UTC, um tipo de backup desconhecido, um campo que falta ou de tipo errado recusa o relatório inteiro, com a causa e a correção, e nada é gravado (FR-009). Um campo desconhecido é descartado na leitura e nunca gravado: os contratos daqui são aditivos (um agente mais novo não pode quebrar um painel mais velho).

## Semântica no painel

- O painel grava `facts_reported_at` com o relógio dele ao aceitar um relatório (FR-013).
- O relatório é idempotente: repetido ou fora de ordem, não regride `last_backup_at` nem reabre um intervalo já fechado.
- O envio é no mínimo a cada minuto (FR-008). Um banco cujo relatório falha numa rodada é registrado no log do agente e não impede os demais.
