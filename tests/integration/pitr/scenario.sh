#!/bin/bash
# Runs inside the OrbStack test VM (scalia-test) as root: PostgreSQL 18 on 55432 with pgBackRest archiving.
# Requires SCALIA_VM_TESTS=1 (see pitr.test.ts). Writes the target time to /root/pitr-target.txt.
set -euo pipefail
P="psql -p 55432 -d scalia_test -X -q"
run() { su postgres -c "$*"; }
run "pgbackrest --stanza=main --type=full backup" >/dev/null 2>&1
run "$P -c \"drop table if exists pitr_probe; create table pitr_probe(id int primary key, at timestamptz not null default now());\""
run "$P -c \"insert into pitr_probe(id) select generate_series(1,100);\""
# The target is the commit time of the first batch, read back from the rows themselves, plus one second.
TARGET=$(su postgres -c "psql -p 55432 -d scalia_test -X -tAc \"select to_char(max(at) at time zone 'UTC' + interval '1 second', 'YYYY-MM-DD HH24:MI:SS') from pitr_probe\"" | tr -d "\n")
# The second batch commits more than a minute after the first, so "one minute before the commit of the second batch"
# falls after the first batch: the restore to that minute keeps batch 1 and loses batch 2 (the RPO window).
sleep 65
run "$P -c \"insert into pitr_probe(id) select generate_series(101,150);\""
run "psql -p 55432 -d scalia_test -X -tAc \"select pg_switch_wal()\"" >/dev/null
sleep 3
# The commit time of the second batch (UTC, to the second), and the restore point one minute before it.
LAST_COMMIT=$(su postgres -c "psql -p 55432 -d scalia_test -X -tAc \"select to_char(max(at) at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') from pitr_probe\"" | tr -d "\n")
MINUTE_TARGET=$(su postgres -c "psql -p 55432 -d scalia_test -X -tAc \"select to_char(max(at) at time zone 'UTC' - interval '1 minute', 'YYYY-MM-DD HH24:MI:SS') from pitr_probe\"" | tr -d "\n")
FIRST_BATCH_END=$(su postgres -c "psql -p 55432 -d scalia_test -X -tAc \"select to_char(max(at) at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') from pitr_probe where id <= 100\"" | tr -d "\n")
if [[ "$FIRST_BATCH_END" > "$MINUTE_TARGET" ]]; then
  echo "scenario: the minute target $MINUTE_TARGET is not after the first batch $FIRST_BATCH_END" >&2
  exit 1
fi
echo "$TARGET" > /root/pitr-target.txt
echo "$LAST_COMMIT" > /root/pitr-last-commit.txt
echo "$MINUTE_TARGET" > /root/pitr-minute-target.txt
echo "target=$TARGET"
echo "minute target=$MINUTE_TARGET last commit=$LAST_COMMIT"
echo "source rows: $(run "psql -p 55432 -d scalia_test -X -tAc \"select count(*) from pitr_probe\"" | tr -d "\n")"
