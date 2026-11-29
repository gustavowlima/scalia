// Where a certificate pair lives on an edge (ADR-025). The agent writes a host's pair as <base>.crt and <base>.key under
// EDGE_CERT_DIR, and the panel names the same files in the config's load_files. The directory is its own, not under
// agent-exec's state: scalia-agent-exec.service keeps /var/lib/scalia-exec at 0700, so the caddy user cannot reach files
// there. tmpfiles.d (images/bootc/app/config/tmpfiles.d/scalia-caddy.conf) creates /var/lib/scalia-caddy and the tls directory
// under it as root:caddy 0750, so the caddy user reads the pair through its group and nothing else does.
export const EDGE_CERT_DIR = "/var/lib/scalia-caddy/tls";

// Caddy's storage encodes a wildcard label as wildcard_ (certmagic), so *.apps.example.com is wildcard_.apps.example.com.
export const certificateFileBase = (host: string): string => host.replace("*", "wildcard_");
