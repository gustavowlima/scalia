import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// A throwaway PKI for the link tests: a CA, a panel certificate for 127.0.0.1 and a VM identity certificate signed by the
// CA. It is written to a scratch directory the test removes. openssl runs with an argv array, never a shell string.
export type Pki = {
  readonly caPem: string;
  readonly panelCertPem: string;
  readonly panelKeyPem: string;
  readonly vmCertPem: string;
  // The VM's identity key as agent-exec returns it: base64 of the PKCS#8 DER (the body of the PEM).
  readonly vmKeyPkcs8Base64: string;
};

const openssl = (dir: string, args: ReadonlyArray<string>): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile("openssl", [...args], { cwd: dir }, (error, _stdout, stderr) =>
      error ? reject(new Error(`openssl ${args[0] ?? ""} failed: ${stderr}`)) : resolve(),
    );
  });

export const makePki = async (dir: string): Promise<Pki> => {
  const at = (name: string) => join(dir, name);
  await writeFile(at("panel.ext"), "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n");
  await writeFile(at("vm.ext"), "basicConstraints=CA:FALSE\nextendedKeyUsage=clientAuth\n");
  await openssl(dir, ["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "ca.key"]);
  await openssl(dir, [
    "req",
    "-x509",
    "-new",
    "-key",
    "ca.key",
    "-subj",
    "/CN=scalia-test-ca",
    "-days",
    "2",
    "-out",
    "ca.pem",
  ]);
  await openssl(dir, ["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "panel.key"]);
  await openssl(dir, [
    "req",
    "-new",
    "-key",
    "panel.key",
    "-subj",
    "/CN=127.0.0.1",
    "-out",
    "panel.csr",
  ]);
  await openssl(dir, [
    "x509",
    "-req",
    "-in",
    "panel.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-set_serial",
    "2",
    "-days",
    "2",
    "-extfile",
    "panel.ext",
    "-out",
    "panel.pem",
  ]);
  await openssl(dir, ["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "vm.key"]);
  await openssl(dir, ["req", "-new", "-key", "vm.key", "-subj", "/CN=vm-test", "-out", "vm.csr"]);
  await openssl(dir, [
    "x509",
    "-req",
    "-in",
    "vm.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-set_serial",
    "3",
    "-days",
    "2",
    "-extfile",
    "vm.ext",
    "-out",
    "vm.pem",
  ]);
  await openssl(dir, ["pkcs8", "-topk8", "-nocrypt", "-in", "vm.key", "-out", "vm.pk8.pem"]);
  const body = (await readFile(at("vm.pk8.pem"), "utf8"))
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("-----"))
    .join("");
  return {
    caPem: await readFile(at("ca.pem"), "utf8"),
    panelCertPem: await readFile(at("panel.pem"), "utf8"),
    panelKeyPem: await readFile(at("panel.key"), "utf8"),
    vmCertPem: await readFile(at("vm.pem"), "utf8"),
    vmKeyPkcs8Base64: body,
  };
};
