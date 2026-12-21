// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- certificate tests use the Node APIs the CA lives on.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "@effect/vitest";

import { loadOrCreateTrafficCa } from "./TrafficCa.ts";

const directories: Array<string> = [];

const caConfig = () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-traffic-ca-"));
  directories.push(dir);
  return {
    dir,
    trafficCaCertPath: NodePath.join(dir, "ca", "ca.pem"),
    trafficCaKeyPath: NodePath.join(dir, "ca", "ca-key.pem"),
    trafficCaBundlePath: NodePath.join(dir, "ca", "ca-bundle.pem"),
  };
};

const firstPem = (chain: string) => chain.slice(0, chain.indexOf("-----END CERTIFICATE-----") + 25);

afterEach(() => {
  for (const dir of directories.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

describe("TrafficCa", () => {
  it("creates a CA with owner-only key permissions and reloads it", async () => {
    const config = caConfig();
    const created = await loadOrCreateTrafficCa(config);
    expect(created.created).toBe(true);
    expect(created.replacedReason).toBeNull();

    const caCert = new NodeCrypto.X509Certificate(created.caPem);
    expect(caCert.ca).toBe(true);
    expect(caCert.subject).toContain("T3Pwn Traffic CA");
    expect(created.fingerprint).toBe(caCert.fingerprint256);
    expect(NodeFS.statSync(config.trafficCaKeyPath).mode & 0o777).toBe(0o600);
    expect(NodeFS.statSync(config.trafficCaCertPath).mode & 0o777).toBe(0o644);

    const bundle = NodeFS.readFileSync(config.trafficCaBundlePath, "utf8");
    expect(bundle).toBe(created.caBundlePem);
    expect(bundle).toContain(created.caPem.trim());
    expect(bundle.split("-----BEGIN CERTIFICATE-----").length).toBeGreaterThan(10);

    NodeFS.chmodSync(config.trafficCaKeyPath, 0o644);
    const reloaded = await loadOrCreateTrafficCa(config);
    expect(reloaded.created).toBe(false);
    expect(reloaded.fingerprint).toBe(created.fingerprint);
    expect(NodeFS.statSync(config.trafficCaKeyPath).mode & 0o777).toBe(0o600);
  });

  it("issues DNS and IP leaves that chain to the CA", async () => {
    const ca = await loadOrCreateTrafficCa(caConfig());
    const caCert = new NodeCrypto.X509Certificate(ca.caPem);

    const dnsLeaf = await ca.leafFor("Lab.Example.Test");
    const dnsCert = new NodeCrypto.X509Certificate(firstPem(dnsLeaf.cert));
    expect(dnsCert.verify(caCert.publicKey)).toBe(true);
    expect(dnsCert.checkIssued(caCert)).toBe(true);
    expect(dnsCert.checkHost("lab.example.test")).toBe("lab.example.test");
    expect(dnsCert.ca).toBe(false);
    expect(dnsLeaf.cert).toContain(ca.caPem.trim());
    expect(dnsCert.checkPrivateKey(NodeCrypto.createPrivateKey(dnsLeaf.key))).toBe(true);
    const lifetimeDays =
      (new Date(dnsCert.validTo).getTime() - new Date(dnsCert.validFrom).getTime()) / 86_400_000;
    expect(lifetimeDays).toBeLessThanOrEqual(398);

    const ipLeaf = await ca.leafFor("127.0.0.1");
    const ipCert = new NodeCrypto.X509Certificate(firstPem(ipLeaf.cert));
    expect(ipCert.verify(caCert.publicKey)).toBe(true);
    expect(ipCert.checkIP("127.0.0.1")).toBe("127.0.0.1");
    expect(ipLeaf.key).toBe(dnsLeaf.key);

    const v6Leaf = await ca.leafFor("[::1]");
    expect(new NodeCrypto.X509Certificate(firstPem(v6Leaf.cert)).checkIP("::1")).toBe("::1");

    expect(await ca.leafFor("lab.example.test")).toBe(dnsLeaf);
  });

  it("sets aside an unusable CA and reports why", async () => {
    const config = caConfig();
    const first = await loadOrCreateTrafficCa(config);
    const other = caConfig();
    await loadOrCreateTrafficCa(other);
    NodeFS.copyFileSync(other.trafficCaKeyPath, config.trafficCaKeyPath);

    const replaced = await loadOrCreateTrafficCa(config);
    expect(replaced.created).toBe(true);
    expect(replaced.replacedReason).toBe("ca-key.pem does not match ca.pem");
    expect(replaced.fingerprint).not.toBe(first.fingerprint);
    const kept = NodeFS.readdirSync(NodePath.dirname(config.trafficCaCertPath));
    expect(kept.some((name) => name.startsWith("ca.pem.unusable-"))).toBe(true);

    NodeFS.writeFileSync(config.trafficCaCertPath, "not a certificate");
    const broken = await loadOrCreateTrafficCa(config);
    expect(broken.replacedReason).toMatch(/^ca\.pem is not a certificate/);

    NodeFS.rmSync(config.trafficCaKeyPath);
    const missing = await loadOrCreateTrafficCa(config);
    expect(missing.replacedReason).toBe("ca-key.pem is missing");
  });
});
