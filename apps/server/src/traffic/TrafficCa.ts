// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- the CA runs inside the proxy worker, which uses Node APIs only.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeTls from "node:tls";

export interface TrafficCaConfig {
  readonly trafficCaCertPath: string;
  readonly trafficCaKeyPath: string;
  readonly trafficCaBundlePath: string;
}

export interface TrafficLeaf {
  readonly cert: string;
  readonly key: string;
}

export interface TrafficCa {
  readonly caPem: string;
  /** System and bundled roots plus our CA: `SSL_CERT_FILE` replaces OpenSSL's store. */
  readonly caBundlePem: string;
  readonly certPath: string;
  readonly keyPath: string;
  readonly bundlePath: string;
  readonly fingerprint: string;
  readonly created: boolean;
  /** Why an existing CA on disk was set aside and replaced; null when it was reused or new. */
  readonly replacedReason: string | null;
  readonly leafFor: (host: string) => Promise<TrafficLeaf>;
}

const DAY_MS = 86_400_000;
const CA_LIFETIME_DAYS = 3650;
const LEAF_LIFETIME_DAYS = 397;
const LEAF_CACHE_MAX = 1024;
const CA_SUBJECT = "CN=T3Pwn Traffic CA (local), O=T3Pwn";
const EC_ALGORITHM = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;

type X509Module = typeof import("@peculiar/x509");

let x509Module: Promise<X509Module> | undefined;

/** @peculiar/x509 needs the reflect-metadata global; load both only when capture is used. */
const loadX509 = (): Promise<X509Module> => {
  x509Module ??= (async () => {
    await import("reflect-metadata");
    const x509 = await import("@peculiar/x509");
    x509.cryptoProvider.set(
      NodeCrypto.webcrypto as unknown as Parameters<typeof x509.cryptoProvider.set>[0],
    );
    return x509;
  })();
  return x509Module;
};

const subtle = NodeCrypto.webcrypto.subtle;

const toPem = (label: string, der: ArrayBuffer): string => {
  const base64 = Buffer.from(der).toString("base64");
  const lines = base64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
};

const randomSerial = (): string => {
  const bytes = NodeCrypto.randomBytes(16);
  bytes[0] = bytes[0]! & 0x7f;
  return bytes.toString("hex");
};

type WebCryptoKey = Parameters<typeof subtle.exportKey>[1];
type WebCryptoKeyPair = { readonly privateKey: WebCryptoKey; readonly publicKey: WebCryptoKey };

const generateEcKeys = (): Promise<WebCryptoKeyPair> =>
  subtle.generateKey(EC_ALGORITHM, true, ["sign", "verify"]) as Promise<WebCryptoKeyPair>;

const exportPrivateKeyPem = async (key: WebCryptoKey): Promise<string> =>
  toPem("PRIVATE KEY", await subtle.exportKey("pkcs8", key));

const normalizeHost = (host: string): string =>
  host
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();

interface LoadedCa {
  readonly certPem: string;
  readonly cert: NodeCrypto.X509Certificate;
  readonly signingKey: WebCryptoKey;
}

const readIfExists = (path: string): string | null => {
  try {
    return NodeFS.readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

/** Returns the CA, or the reason the files on disk cannot be used. */
const parseExistingCa = async (
  certPem: string,
  keyPem: string,
): Promise<LoadedCa | { readonly unusable: string }> => {
  let cert: NodeCrypto.X509Certificate;
  let privateKey: NodeCrypto.KeyObject;
  try {
    cert = new NodeCrypto.X509Certificate(certPem);
  } catch (error) {
    return { unusable: `ca.pem is not a certificate: ${(error as Error).message}` };
  }
  try {
    privateKey = NodeCrypto.createPrivateKey(keyPem);
  } catch (error) {
    return { unusable: `ca-key.pem is not a private key: ${(error as Error).message}` };
  }
  if (!cert.ca) return { unusable: "ca.pem is not a CA certificate" };
  if (!cert.checkPrivateKey(privateKey)) {
    return { unusable: "ca-key.pem does not match ca.pem" };
  }
  if (new Date(cert.validTo).getTime() <= Date.now() + DAY_MS) {
    return { unusable: `ca.pem expired or expires within a day (${cert.validTo})` };
  }
  const details = privateKey.asymmetricKeyDetails;
  if (privateKey.asymmetricKeyType !== "ec" || details?.namedCurve !== "prime256v1") {
    return { unusable: "ca-key.pem is not an ECDSA P-256 key" };
  }
  const signingKey = await subtle.importKey(
    "pkcs8",
    privateKey.export({ type: "pkcs8", format: "der" }),
    EC_ALGORITHM,
    false,
    ["sign"],
  );
  return { certPem, cert, signingKey };
};

const writeFileMode = (path: string, contents: string, mode: number): void => {
  const temporary = `${path}.${process.pid}.tmp`;
  NodeFS.writeFileSync(temporary, contents, { mode });
  NodeFS.chmodSync(temporary, mode);
  NodeFS.renameSync(temporary, path);
};

const createCa = async (x509: X509Module, config: TrafficCaConfig): Promise<LoadedCa> => {
  const keys = await generateEcKeys();
  const now = Date.now();
  const generated = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: randomSerial(),
    name: CA_SUBJECT,
    notBefore: new Date(now - DAY_MS),
    notAfter: new Date(now + CA_LIFETIME_DAYS * DAY_MS),
    keys,
    signingAlgorithm: EC_ALGORITHM,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
        true,
      ),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  const certPem = generated.toString("pem");
  NodeFS.mkdirSync(NodePath.dirname(config.trafficCaKeyPath), { recursive: true, mode: 0o700 });
  writeFileMode(config.trafficCaKeyPath, await exportPrivateKeyPem(keys.privateKey), 0o600);
  writeFileMode(config.trafficCaCertPath, certPem, 0o644);
  return { certPem, cert: new NodeCrypto.X509Certificate(certPem), signingKey: keys.privateKey };
};

const setAside = (path: string): void => {
  try {
    NodeFS.renameSync(path, `${path}.unusable-${Date.now()}`);
  } catch {
    // Missing files have nothing to keep.
  }
};

const systemRoots = (): ReadonlyArray<string> => {
  const roots = new Set<string>(NodeTls.rootCertificates);
  try {
    for (const pem of NodeTls.getCACertificates("system")) roots.add(pem);
  } catch {
    // Older runtimes and some platforms cannot enumerate the system store.
  }
  return [...roots];
};

/**
 * Loads the capture CA from disk, or creates one. A CA that exists but cannot sign (bad PEM,
 * mismatched key, expired, wrong key type) is renamed aside and replaced; `replacedReason` says why.
 */
export const loadOrCreateTrafficCa = async (config: TrafficCaConfig): Promise<TrafficCa> => {
  const x509 = await loadX509();
  const certText = readIfExists(config.trafficCaCertPath);
  const keyText = readIfExists(config.trafficCaKeyPath);

  let loaded: LoadedCa | null = null;
  let replacedReason: string | null = null;
  if (certText !== null && keyText !== null) {
    const parsed = await parseExistingCa(certText, keyText);
    if ("unusable" in parsed) replacedReason = parsed.unusable;
    else loaded = parsed;
  } else if (certText !== null || keyText !== null) {
    replacedReason = certText === null ? "ca.pem is missing" : "ca-key.pem is missing";
  }

  const created = loaded === null;
  if (loaded === null) {
    if (replacedReason !== null) {
      setAside(config.trafficCaCertPath);
      setAside(config.trafficCaKeyPath);
    }
    loaded = await createCa(x509, config);
  } else {
    NodeFS.chmodSync(config.trafficCaKeyPath, 0o600);
  }

  const { certPem, cert, signingKey } = loaded;
  const issuerCert = new x509.X509Certificate(certPem);
  const caNotAfter = new Date(cert.validTo).getTime();
  const caBundlePem = `${[...systemRoots(), certPem].map((pem) => pem.trim()).join("\n")}\n`;
  writeFileMode(config.trafficCaBundlePath, caBundlePem, 0o644);

  // One leaf key for every host: key generation dominates issuance and buys nothing on loopback.
  const leafKeys = await generateEcKeys();
  const leafKeyPem = await exportPrivateKeyPem(leafKeys.privateKey);
  const authorityKeyId = await x509.AuthorityKeyIdentifierExtension.create(issuerCert);

  const issue = async (host: string): Promise<TrafficLeaf> => {
    const now = Date.now();
    const leaf = await x509.X509CertificateGenerator.create({
      serialNumber: randomSerial(),
      subject: `CN=${host}`,
      issuer: issuerCert.subject,
      notBefore: new Date(now - DAY_MS),
      notAfter: new Date(Math.min(now + LEAF_LIFETIME_DAYS * DAY_MS, caNotAfter)),
      publicKey: leafKeys.publicKey,
      signingKey,
      signingAlgorithm: EC_ALGORITHM,
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
        new x509.SubjectAlternativeNameExtension([
          { type: NodeNet.isIP(host) === 0 ? "dns" : "ip", value: host },
        ]),
        authorityKeyId,
      ],
    });
    return { cert: `${leaf.toString("pem")}\n${certPem}`, key: leafKeyPem };
  };

  const cache = new Map<string, Promise<TrafficLeaf>>();
  const leafFor = (rawHost: string): Promise<TrafficLeaf> => {
    const host = normalizeHost(rawHost);
    const cached = cache.get(host);
    if (cached !== undefined) {
      cache.delete(host);
      cache.set(host, cached);
      return cached;
    }
    const pending = issue(host);
    cache.set(host, pending);
    pending.catch(() => cache.delete(host));
    if (cache.size > LEAF_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return pending;
  };

  return {
    caPem: certPem,
    caBundlePem,
    certPath: config.trafficCaCertPath,
    keyPath: config.trafficCaKeyPath,
    bundlePath: config.trafficCaBundlePath,
    fingerprint: cert.fingerprint256,
    created,
    replacedReason,
    leafFor,
  };
};
