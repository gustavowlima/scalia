#!/usr/bin/env bash
# Makes a control-plane bundle (spec control-install), once per cluster, on the operator's machine: a control CA, each node's
# certificates and keys, the shared passwords, and one directory per node to copy to it. The CA key stays in <out>/ca on the
# operator's machine (keep it offline); a node directory holds only that node's files.
#
#   ./bundle.sh --out ./scalia-control --control c1=10.0.0.11 --control c2=10.0.0.12 --witness w1=10.0.0.13 \
#     --panel-host panel.example.com --zot-host registry.example.com
#
# Needs openssl. Refuses to write into an existing directory, so a second run never replaces a CA or a password.
set -euo pipefail

die() { echo "bundle.sh: $1" >&2; exit 1; }
OUT="" PANEL_HOST="" ZOT_HOST="" WITNESS=""
CONTROLS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="${2:-}"; shift 2 ;;
    --control) CONTROLS+=("${2:-}"); shift 2 ;;
    --witness) WITNESS="${2:-}"; shift 2 ;;
    --panel-host) PANEL_HOST="${2:-}"; shift 2 ;;
    --zot-host) ZOT_HOST="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done
command -v openssl >/dev/null 2>&1 || die "openssl is required"
[ -n "$OUT" ] || die "--out is required"
[ ! -e "$OUT" ] || die "$OUT exists: a bundle is made once; use the one there"
[ "${#CONTROLS[@]}" -eq 2 ] || die "two --control name=ip are required (ADR-029: two control nodes and a witness)"
[ -n "$WITNESS" ] || die "--witness name=ip is required"
[ -n "$PANEL_HOST" ] && [ -n "$ZOT_HOST" ] || die "--panel-host and --zot-host are required"
NAME_RE='^[a-z0-9][a-z0-9-]{0,30}=[0-9]{1,3}(\.[0-9]{1,3}){3}$'
for node in "${CONTROLS[@]}" "$WITNESS"; do [[ "$node" =~ $NAME_RE ]] || die "node $node is not name=ipv4"; done

umask 077
mkdir -p "$OUT/ca" "$OUT/ci"
CA="$OUT/ca"
openssl ecparam -name prime256v1 -genkey -noout -out "$CA/ca.key"
openssl req -x509 -new -key "$CA/ca.key" -sha256 -days 3650 -subj "/CN=Scalia control CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -addext "subjectKeyIdentifier=hash" -out "$CA/ca.crt" 2>/dev/null

# issue <dir> <file stem> <CN> <extendedKeyUsage> [subjectAltName]
issue() {
  local dir="$1" stem="$2" cn="$3" eku="$4" san="${5:-}" ext
  openssl ecparam -name prime256v1 -genkey -noout -out "$dir/$stem.key"
  openssl req -new -key "$dir/$stem.key" -subj "/CN=$cn" -out "$dir/$stem.csr" 2>/dev/null
  ext="$(mktemp)"
  { echo "basicConstraints=critical,CA:FALSE"; echo "keyUsage=critical,digitalSignature,keyEncipherment"
    echo "extendedKeyUsage=$eku"; [ -z "$san" ] || echo "subjectAltName=$san"
    # Key identifiers: Python 3.13 (Patroni) refuses a chain without them (VERIFY_X509_STRICT).
    echo "subjectKeyIdentifier=hash"; echo "authorityKeyIdentifier=keyid,issuer"; } > "$ext"
  openssl x509 -req -in "$dir/$stem.csr" -CA "$CA/ca.crt" -CAkey "$CA/ca.key" -CAcreateserial -days 825 -sha256 \
    -extfile "$ext" -out "$dir/$stem.crt" 2>/dev/null
  rm -f "$dir/$stem.csr" "$ext"
}
secret() { openssl rand -base64 33 | tr -d '/+=\n' | cut -c1-40; }

# The members, in order: the two control nodes, then the witness.
ETCD_CLUSTER="" ETCD_HOSTS="" CONTROL_IPS=""
for node in "${CONTROLS[@]}" "$WITNESS"; do
  name="${node%%=*}" ip="${node#*=}"
  ETCD_CLUSTER="${ETCD_CLUSTER:+$ETCD_CLUSTER,}$name=https://$ip:2380"
  ETCD_HOSTS="${ETCD_HOSTS:+$ETCD_HOSTS, }\"$ip:2379\""
done
for node in "${CONTROLS[@]}"; do CONTROL_IPS="${CONTROL_IPS:+$CONTROL_IPS }${node#*=}"; done

# The shared passwords: one value per cluster, the same on both control nodes (replication, the panel's database user, the
# panel's Better Auth secret, the Zot users, the metrics store's login).
cat > "$OUT/cluster.env" <<EOF
PG_SUPERUSER_PASSWORD=$(secret)
PG_REPLICATION_PASSWORD=$(secret)
PG_REWIND_PASSWORD=$(secret)
PATRONI_RESTAPI_PASSWORD=$(secret)
PANEL_DB_PASSWORD=$(secret)
BETTER_AUTH_SECRET=$(secret)
ZOT_CI_PASSWORD=$(secret)
ZOT_AGENT_PASSWORD=$(secret)
VICTORIA_PASSWORD=$(secret)
EOF

for node in "${CONTROLS[@]}" "$WITNESS"; do
  name="${node%%=*}" ip="${node#*=}" dir="$OUT/$name"
  role=control
  [ "$node" = "$WITNESS" ] && role=witness
  mkdir -p "$dir"
  cp "$CA/ca.crt" "$dir/ca.crt"
  issue "$dir" etcd-peer "$name" "serverAuth,clientAuth" "IP:$ip,DNS:$name"
  # clientAuth too: etcd's HTTP gateway dials its own gRPC port with the server certificate (client-cert-auth is on).
  issue "$dir" etcd-server "$name" "serverAuth,clientAuth" "IP:$ip,IP:127.0.0.1,DNS:$name,DNS:localhost"
  cat > "$dir/node.env" <<EOF
ROLE=$role
NODE_NAME=$name
BIND_IP=$ip
ETCD_INITIAL_CLUSTER=$ETCD_CLUSTER
ETCD_HOSTS='[$ETCD_HOSTS]'
CONTROL_IPS='$CONTROL_IPS'
PANEL_HOST=$PANEL_HOST
ZOT_HOST=$ZOT_HOST
EOF
  if [ "$role" = control ]; then
    issue "$dir" etcd-client "patroni-$name" "clientAuth"
    issue "$dir" rest "$name" "serverAuth,clientAuth" "IP:$ip,DNS:$name"
    issue "$dir" pg "$name" "serverAuth" "IP:$ip,IP:127.0.0.1,DNS:$name,DNS:localhost"
    issue "$dir" panel-proxy "$PANEL_HOST" "serverAuth" "DNS:$PANEL_HOST"
    issue "$dir" zot-proxy "$ZOT_HOST" "serverAuth" "DNS:$ZOT_HOST"
    # Between the two panel proxies (spec panel-leader): client and server certificate of the internal site.
    issue "$dir" panel-peer panel-peer "serverAuth,clientAuth" "DNS:panel-peer,IP:$ip"
    cp "$OUT/cluster.env" "$dir/cluster.env"
  fi
done
# CI's client certificate for pushes to Zot (CN=ci-push, mapped by the Zot proxy).
issue "$OUT/ci" ci-push ci-push "clientAuth"
cp "$CA/ca.crt" "$OUT/ci/ca.crt"
rm -f "$CA/ca.srl"
echo "bundle.sh: bundle written to $OUT. Copy $OUT/<node> to each node; keep $OUT/ca offline. Agents trust $OUT/ca/ca.crt (--panel-ca)."
