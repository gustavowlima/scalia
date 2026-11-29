#!/usr/bin/env bash
# Installs a Scalia control node or the witness (spec control-install) on a systemd Linux host, from its bundle directory
# (packaging/control/bundle.sh). A control node runs etcd, Postgres under Patroni, the router to the primary, Zot and its proxy,
# VictoriaLogs and VictoriaMetrics, and (once scalia init has run) the panel and its proxy. The witness runs etcd only.
#
#   sudo ./install.sh --node-dir ./c1 --peer-cidr 10.0.0.0/24 --panel-dist ./panel-dist \
#     --caddy-image registry.example.com/scalia/caddy@sha256:... \
#     --s3-endpoint https://s3.example.com --s3-bucket scalia-zot --s3-region us-east-1 --s3-credentials-file s3.env \
#     [--panel-env extra.env] [--panel-url https://panel.example.com:8443] [--check]
#   sudo ./install.sh --node-dir ./w1 --peer-cidr 10.0.0.0/24        # the witness
#
# Safe to run again: the etcd and Postgres data and the panel's files are kept; configs, units and binaries are replaced.
# --s3-credentials-file holds AWS_ACCESS_KEY_ID= and AWS_SECRET_ACCESS_KEY= lines. --panel-env lines are added to panel.env.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
NODE_DIR="" PEER_CIDR="" PANEL_DIST="" CADDY_IMAGE="" S3_ENDPOINT="" S3_BUCKET="" S3_REGION="" S3_CREDS="" PANEL_ENV=""
PANEL_URL="" CHECK_ONLY=0
# shellcheck source=images.env
. "$HERE/images.env"
die() { echo "install.sh: $1" >&2; exit 1; }
while [ $# -gt 0 ]; do
  case "$1" in
    --node-dir) NODE_DIR="${2:-}"; shift 2 ;;
    --peer-cidr) PEER_CIDR="${2:-}"; shift 2 ;;
    --panel-dist) PANEL_DIST="${2:-}"; shift 2 ;;
    --caddy-image) CADDY_IMAGE="${2:-}"; shift 2 ;;
    --zot-image) ZOT_IMAGE="${2:-}"; shift 2 ;;
    --victoria-logs-image) VICTORIA_LOGS_IMAGE="${2:-}"; shift 2 ;;
    --victoria-metrics-image) VICTORIA_METRICS_IMAGE="${2:-}"; shift 2 ;;
    --s3-endpoint) S3_ENDPOINT="${2:-}"; shift 2 ;;
    --s3-bucket) S3_BUCKET="${2:-}"; shift 2 ;;
    --s3-region) S3_REGION="${2:-}"; shift 2 ;;
    --s3-credentials-file) S3_CREDS="${2:-}"; shift 2 ;;
    --panel-env) PANEL_ENV="${2:-}"; shift 2 ;;
    --panel-url) PANEL_URL="${2:-}"; shift 2 ;;
    --check) CHECK_ONLY=1; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done
[ -f "$NODE_DIR/node.env" ] || die "--node-dir must name this node's bundle directory (it holds node.env)"
# shellcheck source=/dev/null
. "$NODE_DIR/node.env"
case "$ROLE" in control|witness) ;; *) die "node.env names role $ROLE; expected control or witness" ;; esac

# 1. The host tools. Nothing is changed before this passes.
missing=()
need() { command -v "$1" >/dev/null 2>&1 || missing+=("$1 (Debian/Ubuntu: $2; Fedora/RHEL: $3)"); }
need systemctl systemd systemd
need systemd-sysusers systemd systemd
need systemd-tmpfiles systemd systemd
need etcd etcd-server etcd
PG_BIN_DIR=""
if [ "$ROLE" = control ]; then
  need patroni "patroni python3-psycopg2 python3-etcd" "patroni patroni-etcd"
  # Patroni's etcd3 store and its Postgres driver are Python modules of the interpreter Patroni runs on.
  if command -v patroni >/dev/null 2>&1; then
    interpreter="$(head -1 "$(command -v patroni)" | sed -n 's|^#! *\([^ ]*\).*|\1|p')"
    [ -z "$interpreter" ] || "$interpreter" -c 'import etcd, psycopg2' 2>/dev/null \
      || missing+=("Patroni's Python modules etcd and psycopg2 (Debian/Ubuntu: python3-etcd python3-psycopg2; Fedora/RHEL: patroni-etcd)")
  fi
  need haproxy haproxy haproxy
  need psql postgresql-client postgresql
  need podman podman podman
  # The distribution's PostgreSQL server binaries: pg_config's, else the newest /usr/lib/postgresql/<v>/bin or /usr/pgsql-<v>/bin.
  if command -v pg_config >/dev/null 2>&1 && [ -x "$(pg_config --bindir)/postgres" ]; then PG_BIN_DIR="$(pg_config --bindir)"; fi
  if [ -z "$PG_BIN_DIR" ]; then
    PG_BIN_DIR="$(ls -d /usr/lib/postgresql/*/bin /usr/pgsql-*/bin 2>/dev/null | sort -V | tail -1 || true)"
  fi
  [ -n "$PG_BIN_DIR" ] && [ -x "$PG_BIN_DIR/postgres" ] || missing+=("the PostgreSQL server (Debian/Ubuntu: postgresql; Fedora/RHEL: postgresql-server)")
fi
if [ "${#missing[@]}" -gt 0 ]; then
  echo "install.sh: this host lacks what a Scalia $ROLE node needs; install it, then run install.sh again:" >&2
  printf '  - %s\n' "${missing[@]}" >&2
  exit 1
fi
[ "$CHECK_ONLY" -eq 1 ] && { echo "install.sh: the host has every tool a $ROLE node needs"; exit 0; }

[ "$(id -u)" -eq 0 ] || die "run as root"
[ -n "$PEER_CIDR" ] || die "--peer-cidr is required (the network of the control nodes, for pg_hba)"
if [ "$ROLE" = control ]; then
  [ -f "$NODE_DIR/cluster.env" ] || die "$NODE_DIR/cluster.env is missing: a control node's directory holds it"
  [ -x "$PANEL_DIST/scalia-api" ] && [ -x "$PANEL_DIST/scalia-migrate" ] && [ -d "$PANEL_DIST/migrations" ] \
    || die "--panel-dist must name build-panel.sh's output (scalia-api, scalia-migrate, scalia, migrations/)"
  [ -n "$CADDY_IMAGE" ] || die "--caddy-image is required (images/caddy, by digest)"
  [ -n "$S3_ENDPOINT" ] && [ -n "$S3_BUCKET" ] && [ -n "$S3_REGION" ] && [ -f "$S3_CREDS" ] \
    || die "Zot needs --s3-endpoint, --s3-bucket, --s3-region and --s3-credentials-file"
  [ -z "$PANEL_ENV" ] || [ -f "$PANEL_ENV" ] || die "--panel-env must name a file"
  # shellcheck source=/dev/null
  . "$NODE_DIR/cluster.env"
  [ -n "${VICTORIA_PASSWORD:-}" ] || die "cluster.env has no VICTORIA_PASSWORD (a bundle made before spec metrics-two-nodes): add one random value to every control node's cluster.env"
fi

# put <source> <target> <mode> <owner:group>
put() { install -D -m "$3" -o "${4%%:*}" -g "${4##*:}" "$1" "$2"; }
# render <template> <target> <mode> <owner:group> KEY=VALUE...: each __KEY__ is replaced by its value.
render() {
  local template="$1" target="$2" mode="$3" owner="$4" text
  shift 4
  text="$(cat "$template")"
  for pair in "$@"; do text="${text//__${pair%%=*}__/${pair#*=}}"; done
  install -d "$(dirname "$target")"
  ( umask 077; printf '%s\n' "$text" > "$target.new" )
  chown "$owner" "$target.new"; chmod "$mode" "$target.new"; mv "$target.new" "$target"
}

# 2. Users and directories.
# The witness needs only etcd's user, which its package makes; a control node also gets the panel's.
if [ "$ROLE" = control ]; then
  put "$HERE/sysusers.d/scalia-control.conf" /etc/sysusers.d/scalia-control.conf 0644 root:root
  systemd-sysusers /etc/sysusers.d/scalia-control.conf
fi
put "$HERE/tmpfiles.d/scalia.conf" /etc/tmpfiles.d/scalia.conf 0644 root:root
systemd-tmpfiles --create /etc/tmpfiles.d/scalia.conf

# 3. etcd: the member's certificates and config. initial-cluster-state new is ignored once the data directory holds a member.
for f in ca.crt etcd-peer.crt etcd-peer.key etcd-server.crt etcd-server.key; do
  put "$NODE_DIR/$f" "/etc/etcd/tls/${f#etcd-}" 0600 etcd:etcd
done
etcd_template="$HERE/etcd/etcd.yaml"
[ "$ROLE" = witness ] && etcd_template="$HERE/etcd-witness/etcd.yaml"
render "$etcd_template" /etc/etcd/etcd.yaml 0644 root:root ETCD_NAME="$NODE_NAME" BIND_IP="$BIND_IP" \
  ETCD_INITIAL_CLUSTER="$ETCD_INITIAL_CLUSTER"
put "$HERE/systemd/etcd.service" /etc/systemd/system/etcd.service 0644 root:root

if [ "$ROLE" = control ]; then
  # 4. Postgres under Patroni. The distribution's own postgresql and patroni services are stopped: Patroni runs Postgres here.
  systemctl disable --now postgresql.service patroni.service >/dev/null 2>&1 || true
  install -d -m 0700 -o postgres -g postgres /etc/patroni/tls
  put "$NODE_DIR/ca.crt" /etc/patroni/tls/ca.crt 0644 postgres:postgres
  for f in rest pg etcd-client; do
    put "$NODE_DIR/$f.crt" "/etc/patroni/tls/$f.crt" 0644 postgres:postgres
    put "$NODE_DIR/$f.key" "/etc/patroni/tls/$f.key" 0600 postgres:postgres
  done
  render "$HERE/patroni/patroni.yml" /etc/patroni/patroni.yml 0644 root:root PATRONI_NAME="$NODE_NAME" BIND_IP="$BIND_IP" \
    ETCD_HOSTS="$ETCD_HOSTS" PEER_CIDR="$PEER_CIDR" PG_BIN_DIR="$PG_BIN_DIR"
  put "$HERE/patroni/post-bootstrap.sh" /etc/patroni/post-bootstrap.sh 0755 root:root
  render "$HERE/env/patroni.env.tmpl" /etc/scalia/patroni.env 0640 root:postgres \
    PG_SUPERUSER_PASSWORD="$PG_SUPERUSER_PASSWORD" PG_REPLICATION_PASSWORD="$PG_REPLICATION_PASSWORD" \
    PG_REWIND_PASSWORD="$PG_REWIND_PASSWORD" PATRONI_RESTAPI_PASSWORD="$PATRONI_RESTAPI_PASSWORD" \
    PANEL_DB_PASSWORD="$PANEL_DB_PASSWORD"
  servers=""
  i=0
  for ip in $CONTROL_IPS; do i=$((i + 1)); servers="$servers    server pg$i $ip:5432"$'\n'; done
  render "$HERE/haproxy/scalia-pg-router.cfg" /etc/scalia/pg-router.cfg 0644 root:root PG_SERVERS="${servers%$'\n'}"
  for unit in scalia-patroni scalia-pg-router scalia-panel-migrate scalia-panel; do
    put "$HERE/systemd/$unit.service" "/etc/systemd/system/$unit.service" 0644 root:root
  done

  # 5. The panel: binaries, migrations, web build, settings. The database is reached through the router (127.0.0.1:6432),
  # with TLS to whichever node is primary, verified: both nodes' Postgres certificates name 127.0.0.1, and the panel trusts the
  # control CA through NODE_EXTRA_CA_CERTS.
  put "$PANEL_DIST/scalia-api" /usr/libexec/scalia/scalia-api 0755 root:root
  put "$PANEL_DIST/scalia-migrate" /usr/libexec/scalia/scalia-migrate 0755 root:root
  [ ! -x "$PANEL_DIST/scalia" ] || put "$PANEL_DIST/scalia" /usr/local/bin/scalia 0755 root:root
  for step in agent-ca first-admin; do
    [ ! -x "$PANEL_DIST/scalia-init-$step" ] || put "$PANEL_DIST/scalia-init-$step" "/usr/libexec/scalia/scalia-init-$step" 0755 root:root
  done
  rm -rf /usr/share/scalia/migrations.new /usr/share/scalia/web.new
  install -d /usr/share/scalia
  cp -R "$PANEL_DIST/migrations" /usr/share/scalia/migrations.new
  rm -rf /usr/share/scalia/migrations && mv /usr/share/scalia/migrations.new /usr/share/scalia/migrations
  if [ -d "$PANEL_DIST/web" ]; then
    cp -R "$PANEL_DIST/web" /usr/share/scalia/web.new
    rm -rf /usr/share/scalia/web && mv /usr/share/scalia/web.new /usr/share/scalia/web
  fi
  put "$NODE_DIR/ca.crt" /etc/scalia/control-ca.crt 0644 root:root
  db_url="postgresql://scalia:$PANEL_DB_PASSWORD@127.0.0.1:6432/scalia_panel?sslmode=require"
  render "$HERE/env/migrate.env.tmpl" /etc/scalia/migrate.env 0600 root:root PANEL_DB_URL="$db_url"
  render "$HERE/env/panel.env.tmpl" /etc/scalia/panel.env 0600 root:root PANEL_DB_URL="$db_url" \
    BETTER_AUTH_SECRET="$BETTER_AUTH_SECRET" PANEL_PUBLIC_URL="${PANEL_URL:-https://$PANEL_HOST:8443}" \
    AGENT_CA_CERT_FILE=/etc/scalia/agent-ca.pem AGENT_CA_KEY_FILE=/etc/scalia/agent-ca.key
  for env in migrate panel; do echo "NODE_EXTRA_CA_CERTS=/etc/scalia/control-ca.crt" >> "/etc/scalia/$env.env"; done
  # The metrics store on both control nodes, this one first (spec metrics-two-nodes): the panel writes to each, reads from either.
  metrics_urls="http://panel:$VICTORIA_PASSWORD@$BIND_IP:8428"
  for ip in $CONTROL_IPS; do [ "$ip" = "$BIND_IP" ] || metrics_urls="$metrics_urls,http://panel:$VICTORIA_PASSWORD@$ip:8428"; done
  echo "SCALIA_METRICS_URL=$metrics_urls" >> /etc/scalia/panel.env
  ( umask 077; printf 'httpAuth_username=panel\nhttpAuth_password=%s\n' "$VICTORIA_PASSWORD" > /etc/scalia/victoria.env )
  # scalia init reads panel.env too (its steps check the migrations), so the folder the units set is written here as well.
  echo "SCALIA_MIGRATIONS_DIR=/usr/share/scalia/migrations" >> /etc/scalia/panel.env
  [ -z "$PANEL_ENV" ] || grep -vE '^\s*(#|$)' "$PANEL_ENV" >> /etc/scalia/panel.env

  # 6. The proxies. The panel proxy trusts the agent CA scalia init writes; until then it has no trust pool and does not start.
  put "$HERE/panel-proxy.Caddyfile" /etc/panel-proxy/Caddyfile 0644 root:root
  put "$NODE_DIR/panel-proxy.crt" /etc/panel-proxy/tls/server.crt 0644 root:root
  put "$NODE_DIR/panel-proxy.key" /etc/panel-proxy/tls/server.key 0600 root:root
  # Between the two proxies (spec panel-leader): the peer certificate and the control CA that issued it.
  [ -f "$NODE_DIR/panel-peer.crt" ] || die "$NODE_DIR has no panel-peer.crt (a bundle made before spec panel-leader): make the bundle again"
  put "$NODE_DIR/panel-peer.crt" /etc/panel-proxy/tls/peer.crt 0644 root:root
  put "$NODE_DIR/panel-peer.key" /etc/panel-proxy/tls/peer.key 0600 root:root
  put "$NODE_DIR/ca.crt" /etc/panel-proxy/tls/control-ca.crt 0644 root:root
  peer_ip=""
  for ip in $CONTROL_IPS; do [ "$ip" = "$BIND_IP" ] || peer_ip="$ip"; done
  [ ! -f /etc/scalia/agent-ca.pem ] || put /etc/scalia/agent-ca.pem /etc/panel-proxy/tls/scalia-agent-ca.crt 0644 root:root
  render "$HERE/env/panel-proxy.env.tmpl" /etc/scalia/panel-proxy.env 0600 root:root PANEL_HOST="$PANEL_HOST" BIND_IP="$BIND_IP" \
    PEER_IP="${peer_ip:-$BIND_IP}" PEER_CIDR="$PEER_CIDR"
  put "$HERE/zot/zot-proxy.Caddyfile" /etc/zot-proxy/Caddyfile 0644 root:root
  put "$NODE_DIR/zot-proxy.crt" /etc/zot-proxy/tls/server.crt 0644 root:root
  put "$NODE_DIR/zot-proxy.key" /etc/zot-proxy/tls/server.key 0600 root:root
  # Zot's clients: ci-push (control CA) and the VMs (agent CA, once scalia init wrote it).
  cat "$NODE_DIR/ca.crt" $( [ -f /etc/scalia/agent-ca.pem ] && echo /etc/scalia/agent-ca.pem ) > /etc/zot-proxy/tls/scalia-ca.crt
  chmod 0644 /etc/zot-proxy/tls/scalia-ca.crt
  ci_basic="$(printf 'ci-push:%s' "$ZOT_CI_PASSWORD" | base64 | tr -d '\n')"
  agent_basic="$(printf 'agent-pull:%s' "$ZOT_AGENT_PASSWORD" | base64 | tr -d '\n')"
  render "$HERE/env/zot-proxy.env.tmpl" /etc/scalia/zot-proxy.env 0600 root:root ZOT_HOST="$ZOT_HOST" BIND_IP="$BIND_IP" \
    BASE64_CI_PUSH_CREDENTIALS="$ci_basic" BASE64_AGENT_PULL_CREDENTIALS="$agent_basic"

  # 7. Zot: its config with the operator's bucket, and the bcrypt htpasswd made by our Caddy image (the password goes on stdin).
  podman pull --quiet "$CADDY_IMAGE" >/dev/null
  render "$HERE/zot/zot.json" /etc/zot/config.json 0644 root:root S3_REGION="$S3_REGION" S3_BUCKET="$S3_BUCKET" \
    S3_ENDPOINT="$S3_ENDPOINT"
  hash() { printf '%s\n%s\n' "$1" "$1" | podman run --rm -i --network none "$CADDY_IMAGE" hash-password 2>/dev/null | tail -1; }
  ( umask 077; { echo "ci-push:$(hash "$ZOT_CI_PASSWORD")"; echo "agent-pull:$(hash "$ZOT_AGENT_PASSWORD")"; } > /etc/zot/htpasswd )
  chmod 0644 /etc/zot/htpasswd
  ( umask 077; grep -E '^(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY)=' "$S3_CREDS" > /etc/scalia/zot.env )
  install -d -m 0700 /var/cache/zot /var/lib/panel-proxy /var/lib/zot-proxy /var/lib/victoria/logs /var/lib/victoria/metrics

  # 8. The containers: Quadlet units with their images.
  install -d -m 0755 /etc/containers/systemd
  for unit in "$HERE"/quadlet/*.container; do
    render "$unit" "/etc/containers/systemd/$(basename "$unit")" 0644 root:root CADDY_IMAGE="$CADDY_IMAGE" \
      ZOT_IMAGE="$ZOT_IMAGE" VICTORIA_LOGS_IMAGE="$VICTORIA_LOGS_IMAGE" VICTORIA_METRICS_IMAGE="$VICTORIA_METRICS_IMAGE" \
      BIND_IP="$BIND_IP"
  done
  for image in "$ZOT_IMAGE" "$VICTORIA_LOGS_IMAGE" "$VICTORIA_METRICS_IMAGE"; do podman pull --quiet "$image" >/dev/null; done
fi

# 9. Start. etcd does not report ready until a quorum of members is up, so it is started without waiting. The panel and its
# proxy start once scalia init has written the KEK and the agent CA (on the second node: once they were copied there).
systemctl daemon-reload
systemctl enable etcd.service >/dev/null 2>&1
systemctl restart --no-block etcd.service
if [ "$ROLE" = control ]; then
  systemctl enable scalia-pg-router.service scalia-patroni.service >/dev/null 2>&1
  systemctl restart scalia-pg-router.service
  # A running Patroni is reloaded (it re-reads its config) rather than restarted: a restart restarts Postgres and moves the
  # primary, so every rerun of this script would cause a switchover.
  if systemctl is-active --quiet scalia-patroni.service; then systemctl reload scalia-patroni.service
  else systemctl start --no-block scalia-patroni.service; fi
  systemctl restart scalia-zot.service scalia-zot-proxy.service victoria-logs.service victoria-metrics.service
  if [ -f /etc/scalia/kek ] && [ -f /etc/scalia/agent-ca.pem ] && [ -f /etc/scalia/agent-ca.key ]; then
    systemctl enable scalia-panel.service >/dev/null 2>&1
    # A migrate step that failed while there was no primary may have hit its start limit; the rerun starts it clean.
    systemctl reset-failed scalia-panel-migrate.service scalia-panel.service >/dev/null 2>&1 || true
    systemctl restart --no-block scalia-panel.service
    systemctl restart scalia-panel-proxy.service
    echo "install.sh: control node $NODE_NAME installed; the panel starts once Patroni has a primary"
  else
    echo "install.sh: control node $NODE_NAME installed. The panel waits for scalia init (first node) or its copied files:"
    echo "  /etc/scalia/kek, /etc/scalia/agent-ca.pem, /etc/scalia/agent-ca.key; then run install.sh again"
  fi
else
  echo "install.sh: witness $NODE_NAME installed (etcd)"
fi
