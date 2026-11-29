// The agent's state directory. agent-net keeps identity.json here, and agent-exec's disk wipe reads the same file to decide
// whether the VM's certificate is still live. agent-exec has no settings of its own for this, so the directory is one fixed
// value that both processes use (main.ts refuses any other); the wipe and agent-net cannot then disagree about the file.
export const AGENT_STATE_DIR = "/var/lib/scalia/state";
export const IDENTITY_FILE = "identity.json";
// The vault marker: agent-net's first boot writes it once agent-exec has answered vault.provision, and disk.wipe writes
// it ({"option":"wiped"}) so a wiped VM is not provisioned again by its next start. The wipe keeps this one file.
export const VAULT_MARKER_FILE = "vault-provisioned.json";
