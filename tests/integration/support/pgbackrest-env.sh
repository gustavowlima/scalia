#!/usr/bin/env bash
# Prepares what tests/integration/backup-reliability.test.ts and apps/agent/test/vm-database-restore.test.ts need (spec
# 005-database-backup-reliability): rootful Podman set up the way agent-exec expects, a local S3 store with a throwaway TLS certificate, the
# Scalia Postgres image with that certificate's CA in its trust store, held by digest in a local registry, and the settings the tests read.
# Run as root on a Linux host with Podman 4.4 or newer, openssl and curl, from anywhere:
#   sudo tests/integration/support/pgbackrest-env.sh <env-file>
# The settings are appended to <env-file>: `$GITHUB_ENV` in the CI job, a file to `source` on the Magalu test VM.
set -euo pipefail

ENV_FILE="${1:?usage: pgbackrest-env.sh <env-file>}"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
# The build context is temporary. The store's certificate and key are not: the store is stopped and started again by the outage scenarios,
# and a container whose bind-mounted directory is gone cannot start ("crun: cannot stat ...").
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
CERTS="/var/lib/scalia-pgbackrest-ci"
rm -rf "$CERTS"
install -d -m 0755 "$CERTS"

# Pinned by digest, like every image in this repository.
S3_IMAGE="docker.io/chrislusf/seaweedfs:4.56@sha256:01e431db4f26c46be5c9a038e52931e7a067066b4d1fa3cbf08f720481f8466d"
REGISTRY_IMAGE="docker.io/library/registry:2.8.3@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373"
S3_NAME="scalia-ci-s3"
KEY="ci-access-key"
SECRET="ci-secret-key"
BUCKET="scalia-ci"
REGION="us-east-1"
# The address of the bridge of the test network: the database containers reach the store on the host through it.
GATEWAY="10.89.50.1"

say() { echo "pgbackrest-env: $*"; }

# 1. The host as agent-exec expects it: a wide range for UserNS=auto, and the network the tests put the databases on.
for map in /etc/subuid /etc/subgid; do
  grep -q '^containers:' "$map" 2>/dev/null || echo "containers:2147483647:2147483648" >> "$map"
done
podman network exists scalia-pgtest || podman network create --subnet 10.89.50.0/24 scalia-pgtest >/dev/null
say "host ready: $(podman --version), AppArmor $(cat /sys/module/apparmor/parameters/enabled 2>/dev/null || echo n/a)"

# 2. A certificate for the store, valid for the bridge address and for the host itself, for two days.
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$CERTS/s3.key" -out "$CERTS/s3.crt" -days 2 \
  -subj "/CN=scalia-ci-s3" -addext "subjectAltName=IP:${GATEWAY},IP:127.0.0.1,DNS:localhost" 2>/dev/null
cat > "$CERTS/s3.json" <<JSON
{"identities":[{"name":"ci","credentials":[{"accessKey":"${KEY}","secretKey":"${SECRET}"}],"actions":["Admin","Read","Write","List","Tagging"]}]}
JSON
# The store runs as a user of its own: it must be able to enter the directory and read the files.
chmod 0644 "$CERTS/s3.key" "$CERTS/s3.crt" "$CERTS/s3.json"

# 3. The store, on the host network, and the bucket. It must listen on every interface (-ip.bind): by default it listens only on the host's
# main address and on 127.0.0.1, and the database containers reach it through the bridge address. It is a throwaway store with a throwaway key.
podman rm -f "$S3_NAME" >/dev/null 2>&1 || true
podman run -d --name "$S3_NAME" --network host -v "$CERTS:/certs:ro" "$S3_IMAGE" \
  server -dir=/data -ip.bind=0.0.0.0 -s3 -s3.port=8333 -s3.cert.file=/certs/s3.crt -s3.key.file=/certs/s3.key -s3.config=/certs/s3.json >/dev/null
for _ in $(seq 1 60); do
  curl -s -o /dev/null -m 2 --cacert "$CERTS/s3.crt" "https://127.0.0.1:8333/" && break
  sleep 1
done
# A failing curl must not end the script before the cause is printed: the store's own log is what says why.
code="$(curl -s -o /dev/null -w '%{http_code}' --cacert "$CERTS/s3.crt" --aws-sigv4 "aws:amz:${REGION}:s3" -u "${KEY}:${SECRET}" -X PUT "https://127.0.0.1:8333/${BUCKET}" || true)"
if [ "$code" != "200" ]; then
  say "the bucket was not created (HTTP ${code}); the store says:"
  podman logs --tail 20 "$S3_NAME" 2>&1 || true
  exit 1
fi
say "object store up, bucket ${BUCKET} created"

# 4. The image: the repository's own, with the store's CA added, in a local registry so that it has a digest (the agent refuses a tag).
podman build -q -f "$ROOT/images/postgres/Containerfile" -t localhost/scalia-postgres:base "$ROOT/images/postgres" >/dev/null
cp "$CERTS/s3.crt" "$WORK/ci-s3.crt"
cat > "$WORK/Containerfile" <<'CONTAINERFILE'
FROM localhost/scalia-postgres:base
COPY ci-s3.crt /usr/local/share/ca-certificates/scalia-ci-s3.crt
RUN update-ca-certificates
CONTAINERFILE
podman build -q -f "$WORK/Containerfile" -t localhost:5055/scalia-postgres:ci "$WORK" >/dev/null
printf '[[registry]]\nlocation = "localhost:5055"\ninsecure = true\n' > /etc/containers/registries.conf.d/60-scalia-ci.conf
podman rm -f scalia-ci-registry >/dev/null 2>&1 || true
podman run -d --name scalia-ci-registry -p 127.0.0.1:5055:5000 "$REGISTRY_IMAGE" >/dev/null
for _ in $(seq 1 30); do curl -s -o /dev/null -m 2 http://127.0.0.1:5055/v2/ && break; sleep 1; done
podman push --digestfile "$WORK/digest" localhost:5055/scalia-postgres:ci >/dev/null
DIGEST="$(cat "$WORK/digest")"
podman pull -q "localhost:5055/scalia-postgres@${DIGEST}" >/dev/null
say "image held at localhost:5055/scalia-postgres@${DIGEST}"

# 5. What the tests read.
cat >> "$ENV_FILE" <<ENV
SCALIA_CI_PODMAN=1
SCALIA_VM_TESTS=1
SCALIA_CI_S3_CONTAINER=${S3_NAME}
SCALIA_DB_TEST_IMAGE=localhost:5055/scalia-postgres@${DIGEST}
SCALIA_DB_TEST_S3=${GATEWAY}:8333
SCALIA_DB_TEST_KEY=${KEY}
SCALIA_DB_TEST_SECRET=${SECRET}
SCALIA_DB_TEST_BUCKET=${BUCKET}
SCALIA_DB_TEST_REGION=${REGION}
SCALIA_VM_TEST_TIMEOUT_MS=1500000
ENV
say "settings written to ${ENV_FILE}"
