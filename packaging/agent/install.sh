#!/usr/bin/env bash
# Installs the Scalia agent on a systemd Linux host (spec os-agnostic-hosts): agent-exec as a binary on the host (it administers
# the host as root), agent-net and, on an edge, Caddy as Podman services (Quadlet). It checks the host tools first and changes
# nothing when one is missing. Safe to run again: an upgrade replaces the binary, the units and the images, and keeps the VM's
# identity and state (/var/lib/scalia, /var/lib/scalia-exec).
#
#   sudo ./install.sh --panel-url https://panel.example.com:8443 --panel-ca panel-ca.pem \
#     --agent-exec ./agent-exec --agent-net-image registry.example.com/scalia/agent-net@sha256:... \
#     [--token-file token.txt] [--edge --caddy-image registry.example.com/scalia/caddy@sha256:...] [--check]
#     [--vault luks|tpm2|file [--vault-confirm root-disk-file-vault]] [--registry-host zot.example.com:5443]
#     [--signing-key cosign.pub]
#
# --vault picks where the VM's secrets are sealed (default luks; luks and tpm2 need a usable TPM). file keeps the key on the root
# disk and needs the confirm word; the agent checks it. An upgrade without --vault keeps the choice already in agent.env.
# --registry-host names the Zot proxy the VM pulls from with its own certificate (spec registry-pull); kept on upgrade too.
# --signing-key is the organization's cosign public key: agent-exec starts only images signed by a key in /etc/scalia/trust
# (spec vm-trust-key). It is required on a first install and kept on upgrade; a new one is added next to the others. The panel
# never sends keys, so a panel that is taken over cannot make a VM trust an image.
#
# The registration token is read from a file, never from the command line (it would land in the shell history and in ps).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PANEL_URL="" PANEL_CA="" TOKEN_FILE="" AGENT_EXEC="" AGENT_NET_IMAGE="" CADDY_IMAGE="" EDGE=0 CHECK_ONLY=0 VAULT="" VAULT_CONFIRM="" REGISTRY_HOST="" SIGNING_KEY=""

die() { echo "install.sh: $1" >&2; exit 1; }
while [ $# -gt 0 ]; do
  case "$1" in
    --panel-url) PANEL_URL="${2:-}"; shift 2 ;;
    --panel-ca) PANEL_CA="${2:-}"; shift 2 ;;
    --token-file) TOKEN_FILE="${2:-}"; shift 2 ;;
    --agent-exec) AGENT_EXEC="${2:-}"; shift 2 ;;
    --agent-net-image) AGENT_NET_IMAGE="${2:-}"; shift 2 ;;
    --caddy-image) CADDY_IMAGE="${2:-}"; shift 2 ;;
    --vault) VAULT="${2:-}"; shift 2 ;;
    --registry-host) REGISTRY_HOST="${2:-}"; shift 2 ;;
    --vault-confirm) VAULT_CONFIRM="${2:-}"; shift 2 ;;
    --signing-key) SIGNING_KEY="${2:-}"; shift 2 ;;
    --edge) EDGE=1; shift ;;
    --check) CHECK_ONLY=1; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

# 1. The host tools, each with the package that provides it on the two families. Nothing is changed before this passes.
missing=()
need() { command -v "$1" >/dev/null 2>&1 || missing+=("$1 (Debian/Ubuntu: $2; Fedora/RHEL: $3)"); }
need systemctl systemd systemd
need systemd-sysusers systemd systemd
need systemd-tmpfiles systemd systemd
need podman podman podman
need runsc "runsc from gVisor's apt repository" "runsc from gVisor's release binaries"
need nft nftables nftables
need wg wireguard-tools wireguard-tools
need ip iproute2 iproute
need cryptsetup cryptsetup cryptsetup
need losetup util-linux util-linux
need mkfs.ext4 e2fsprogs e2fsprogs
need curl curl curl
need cosign "cosign from the sigstore release .deb" cosign
need sysctl procps procps-ng
if command -v podman >/dev/null 2>&1; then
  version="$(podman version --format '{{.Client.Version}}' 2>/dev/null || echo 0)"
  major="${version%%.*}" rest="${version#*.}" minor="${rest%%.*}"
  if [ "${major:-0}" -lt 4 ] || { [ "${major:-0}" -eq 4 ] && [ "${minor:-0}" -lt 4 ]; }; then
    missing+=("podman 4.4 or newer (found $version): Quadlet runs agent-net, Caddy and the replicas")
  fi
fi
# Each replica takes 65536 ids from the "containers" ranges (UserNS=auto:size=65536); a range already set must hold at least 64.
for idmap in /etc/subuid /etc/subgid; do
  count="$(awk -F: '$1 == "containers" { total += $3 } END { print total + 0 }' "$idmap" 2>/dev/null || echo 0)"
  if [ "$count" -gt 0 ] && [ "$count" -lt 4194304 ]; then
    missing+=("a larger containers range in $idmap ($count ids; each replica takes 65536, so at least 4194304, e.g. containers:2147483647:2147483648)")
  fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "install.sh: this host lacks what the Scalia agent needs; install it, then run install.sh again:" >&2
  printf '  - %s\n' "${missing[@]}" >&2
  exit 1
fi
[ "$CHECK_ONLY" -eq 1 ] && { echo "install.sh: the host has every tool the agent needs"; exit 0; }

[ "$(id -u)" -eq 0 ] || die "run as root (it installs units and the root agent-exec)"
[ -n "$PANEL_URL" ] || die "--panel-url is required (https://<panel>:8443)"
[ -f "$PANEL_CA" ] || die "--panel-ca must name the panel's CA certificate (PEM)"
[ -f "$AGENT_EXEC" ] || die "--agent-exec must name the agent-exec binary"
[ -n "$AGENT_NET_IMAGE" ] || die "--agent-net-image is required (an image reference, by digest)"
[ "$EDGE" -eq 0 ] || [ -n "$CADDY_IMAGE" ] || die "--edge needs --caddy-image"
[ -z "$TOKEN_FILE" ] || [ -f "$TOKEN_FILE" ] || die "--token-file must name a file holding the registration token"
case "$VAULT" in ""|luks|tpm2|file) ;; *) die "--vault must be luks, tpm2 or file" ;; esac
[ "$VAULT" = file ] || [ -z "$VAULT_CONFIRM" ] || die "--vault-confirm goes only with --vault file"
if [ -n "$SIGNING_KEY" ]; then
  [ -f "$SIGNING_KEY" ] && grep -q "BEGIN PUBLIC KEY" "$SIGNING_KEY" || die "--signing-key must name a cosign public key (PEM)"
elif ! compgen -G "/etc/scalia/trust/*.pub" >/dev/null; then
  die "--signing-key is required on a first install: the organization's cosign public key, without it no image can start"
fi

# 2. Users, directories and kernel settings.
install -D -m 0644 "$HERE/sysusers.d/scalia-agent.conf" /etc/sysusers.d/scalia-agent.conf
systemd-sysusers /etc/sysusers.d/scalia-agent.conf
for rule in "$HERE"/tmpfiles.d/*.conf; do
  install -D -m 0644 "$rule" "/etc/tmpfiles.d/$(basename "$rule")"
  systemd-tmpfiles --create "/etc/tmpfiles.d/$(basename "$rule")"
done
install -D -m 0644 "$HERE/sysctl.d/61-scalia-app.conf" /etc/sysctl.d/61-scalia-app.conf
sysctl --quiet --load /etc/sysctl.d/61-scalia-app.conf
install -D -m 0644 "$HERE/containers/containers.conf.d/50-scalia-runtimes.conf" \
  /etc/containers/containers.conf.d/50-scalia-runtimes.conf
# Replicas run with UserNS=auto, which takes each container's ids from the "containers" ranges; one range per replica, 65536
# ids each, so the range is large (the upper half of the id space, above every distribution's own ranges).
for idmap in /etc/subuid /etc/subgid; do
  grep -q '^containers:' "$idmap" 2>/dev/null || echo "containers:2147483647:2147483648" >> "$idmap"
done

# The trusted signing keys: one file per key, named by its digest, so adding a key never replaces another.
if [ -n "$SIGNING_KEY" ]; then
  install -d -m 0755 /etc/scalia/trust
  install -m 0644 "$SIGNING_KEY" "/etc/scalia/trust/$(sha256sum "$SIGNING_KEY" | cut -c1-16).pub"
fi

# 3. agent-exec on the host, and its host units.
install -D -m 0755 "$AGENT_EXEC" /usr/libexec/scalia/agent-exec
for unit in "$HERE"/systemd/*.service; do install -m 0644 "$unit" "/etc/systemd/system/$(basename "$unit")"; done

# 4. The agent's settings. The token is written only when given: an upgrade keeps the VM's identity, and needs none.
install -d -m 0750 -o root -g scalia-agent /etc/scalia
install -m 0644 "$PANEL_CA" /etc/scalia/panel-ca.pem
env_file=/etc/scalia/agent.env
token_line=""
if [ -n "$TOKEN_FILE" ]; then token_line="SCALIA_REGISTRATION_TOKEN=$(tr -d '[:space:]' < "$TOKEN_FILE")"
# Without --token-file, a token already written is kept only until the VM has registered: a used token is single use, so the
# rerun after registration removes it.
elif [ -f "$env_file" ] && [ ! -f /var/lib/scalia/state/identity.json ]; then
  token_line="$(grep '^SCALIA_REGISTRATION_TOKEN=' "$env_file" || true)"
fi
# The vault choice: the one given, else the one already recorded (an upgrade), else luks.
vault_lines="SCALIA_VAULT=luks"
if [ -n "$VAULT" ]; then
  vault_lines="SCALIA_VAULT=$VAULT"
  [ -z "$VAULT_CONFIRM" ] || vault_lines="$vault_lines
SCALIA_VAULT_CONFIRM=$VAULT_CONFIRM"
elif [ -f "$env_file" ] && grep -q '^SCALIA_VAULT=' "$env_file"; then
  vault_lines="$(grep '^SCALIA_VAULT' "$env_file")"
fi
registry_line=""
if [ -n "$REGISTRY_HOST" ]; then registry_line="SCALIA_REGISTRY_HOST=$REGISTRY_HOST"
elif [ -f "$env_file" ]; then registry_line="$(grep '^SCALIA_REGISTRY_HOST=' "$env_file" || true)"; fi
umask 027
{
  echo "SCALIA_PANEL_URL=$PANEL_URL"
  echo "SCALIA_PANEL_CA_FILE=/etc/scalia/panel-ca.pem"
  printf '%s\n' "$vault_lines"
  [ -z "$registry_line" ] || echo "$registry_line"
  [ -z "$token_line" ] || echo "$token_line"
} > "$env_file.new"
chown root:scalia-agent "$env_file.new"
mv "$env_file.new" "$env_file"
umask 022

# 5. agent-net and Caddy as Podman services: the images, and the scalia-agent user's numeric ids (host ids are kept).
uid="$(id -u scalia-agent)" gid="$(getent group scalia-agent | cut -d: -f3)"
install -d -m 0755 /etc/containers/systemd
sed -e "s|__AGENT_NET_IMAGE__|$AGENT_NET_IMAGE|" -e "s|__AGENT_UID__|$uid|" -e "s|__AGENT_GID__|$gid|" \
  "$HERE/quadlet/scalia-agent-net.container" > /etc/containers/systemd/scalia-agent-net.container
podman pull --quiet "$AGENT_NET_IMAGE" >/dev/null
if [ "$EDGE" -eq 1 ]; then
  sed -e "s|__CADDY_IMAGE__|$CADDY_IMAGE|" "$HERE/quadlet/scalia-caddy.container" \
    > /etc/containers/systemd/scalia-caddy.container
  podman pull --quiet "$CADDY_IMAGE" >/dev/null
fi

# 6. Start: agent-exec first (agent-net reaches it through /run/scalia), then agent-net. Caddy starts with the edge's first config.
systemctl daemon-reload
systemctl enable scalia-nftables.service scalia-state-luks.service >/dev/null 2>&1 || true
# restart, not enable --now: an upgrade must run the new binary, and --now leaves a running service on the old one.
systemctl enable scalia-agent-exec.service >/dev/null 2>&1
systemctl restart scalia-agent-exec.service
systemctl restart scalia-agent-net.service
if [ "$EDGE" -eq 1 ] && [ -f /var/lib/scalia-exec/caddy/config.json ]; then systemctl restart scalia-caddy.service; fi
echo "install.sh: the Scalia agent is installed; follow it with: journalctl -u scalia-agent-net -f"
