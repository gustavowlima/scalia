#!/bin/sh
# Patroni's post_bootstrap (spec control-install): runs once, on the first primary, with the superuser's connection string as $1.
# Makes the panel's role and database. The password comes from PANEL_DB_PASSWORD (/etc/scalia/patroni.env), passed to psql as a
# variable, never on the command line.
set -eu
psql "$1" -v ON_ERROR_STOP=1 -v pw="$PANEL_DB_PASSWORD" <<'SQL'
CREATE ROLE scalia LOGIN PASSWORD :'pw';
CREATE DATABASE scalia_panel OWNER scalia;
SQL
