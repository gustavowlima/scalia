#!/bin/bash
# Runs inside the OrbStack test VM (scalia-test) as root: PostgreSQL 18 on 55432 with pgBackRest archiving.
# Requires SCALIA_VM_TESTS=1 (see pitr.test.ts). Writes the target time to /root/pitr-target.txt.
set -euo pipefail
T=$(cat /root/pitr-target.txt)
R=/var/lib/postgresql/18/restore; C=/etc/postgresql/18/main
su postgres -c "/usr/lib/postgresql/18/bin/pg_ctl -D $R stop -m fast" >/dev/null 2>&1 || true
rm -rf $R && mkdir -p $R && chown postgres:postgres $R && chmod 700 $R
su postgres -c "pgbackrest --stanza=main --pg1-path=$R --type=time --target=\"$T+00\" --target-action=promote restore" >/tmp/restore-cmd.log 2>&1
cp $C/postgresql.conf $R/postgresql.conf; cp $C/pg_hba.conf $C/pg_ident.conf $R/
sed -i "s|^data_directory = .*|data_directory = '$R'|; s|^port = .*|port = 55433|; s|^archive_mode = .*|archive_mode = off|; s|^include_dir = .*|include_dir = '$C/conf.d'|" $R/postgresql.conf
chown postgres:postgres $R/postgresql.conf $R/pg_hba.conf $R/pg_ident.conf; chmod 600 $R/postgresql.conf
su postgres -c "/usr/lib/postgresql/18/bin/pg_ctl -D $R -l /tmp/restore-pg.log -w -t 60 start" >/dev/null 2>&1 || { echo "START FAILED"; tail -4 /tmp/restore-pg.log; exit 1; }
sleep 2
echo "target(utc)=$T"
echo "restored: $(su postgres -c "psql -p 55433 -d scalia_test -X -tAc \"select count(*), max(id) from pitr_probe\"" | tr -d "\n")"
echo "in recovery: $(su postgres -c "psql -p 55433 -d scalia_test -X -tAc \"select pg_is_in_recovery()\"")"
echo "source: $(su postgres -c "psql -p 55432 -d scalia_test -X -tAc \"select count(*) from pitr_probe\"")"
