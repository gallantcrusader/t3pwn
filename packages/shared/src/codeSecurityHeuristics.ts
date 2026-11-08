/**
 * Deterministic static detectors for crypto misuse and unsafe deserialization /
 * dynamic code execution in JS/TS and Python source. Pure line scanners, each
 * precision-gated to real security-relevant usage. Ported from 0's
 * crypto-misuse and unsafe-deser detectors (0sec-labs/0, MIT OR Apache-2.0).
 */

export type CodeSecurityCategory = "crypto-misuse" | "unsafe-deserialization" | "code-injection";
export type CodeSecuritySeverity = "critical" | "high";

export interface CodeSecurityHit {
  readonly detector: string;
  readonly category: CodeSecurityCategory;
  readonly severity: CodeSecuritySeverity;
  readonly title: string;
  readonly detail: string;
  /** 1-based line number. */
  readonly line: number;
  readonly snippet: string;
}

/** Source extensions these detectors understand. */
export const CODE_SECURITY_EXTENSIONS: ReadonlySet<string> = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".jsx",
  ".tsx",
  ".py",
]);

const SECURITY_CONTEXT_RX =
  /(?:password|passwd|secret|token|api[_-]?key|apikey|auth|credential|signature|hmac|salt|nonce|session|csrf|otp|mfa|2fa|private[_-]?key|derive|pbkdf)/i;

function lines(source: string): string[] {
  return source.split(/\r?\n/);
}

function snippetOf(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 197)}...` : trimmed;
}

function isCommentLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/*")
  );
}

/** Shannon entropy (bits/char); separates a real embedded secret from a short placeholder. */
function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const char of value) freq.set(char, (freq.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const WEAK_HASH_RX =
  /\b(?:createHash|createHmac)\s*\(\s*['"`](md5|sha1|sha-1|rsa-md5|rsa-sha1)['"`]|\bhashlib\.(md5|sha1)\s*\(|\balgorithm\s*[:=]\s*['"`](md5|sha1|sha-1)['"`]/i;
const CIPHER_IV_RX =
  /\bcreate(?:De)?cipheriv\s*\(\s*[^,]+,\s*(['"`])([^'"`]+)\1\s*,\s*(['"`])([^'"`]+)\3/i;
const HMAC_SECRET_RX =
  /\b(?:createHmac\s*\(\s*['"`][^'"`]+['"`]\s*,\s*|jwt\.sign\s*\([^,]+,\s*)(['"`])([^'"`]{6,})\1/;
const SECRET_ASSIGN_RX =
  /\b(?:secret|secretKey|privateKey|signingKey|api[_-]?key|encryptionKey|jwtSecret|hmacKey|passphrase)\b\s*[:=]\s*(['"`])([^'"`]{8,})\1/i;
const ECB_RX =
  /['"`]\s*(?:aes|des|bf|camellia|rc2|seed)-?(?:128|192|256)?-?ecb\s*['"`]|\bmode\s*[:=]\s*(?:CipherMode\.)?ECB\b|\bMODE_ECB\b|AES\.MODE_ECB/i;
const JWT_NONE_RX = /\balgorithms?\s*[:=]\s*\[?\s*['"`]none['"`]|\balg\s*[:=]\s*['"`]none['"`]/i;
const JWT_VERIFY_RX = /\bjwt\.verify\s*\(/;
const JWT_MIXED_FAMILY_RX =
  /algorithms?\s*[:=]\s*\[[^\]]*\bHS\d{3}\b[^\]]*\b(?:RS|ES|PS)\d{3}\b[^\]]*\]|algorithms?\s*[:=]\s*\[[^\]]*\b(?:RS|ES|PS)\d{3}\b[^\]]*\bHS\d{3}\b[^\]]*\]/i;
const MATH_RANDOM_RX = /\bMath\.random\s*\(\s*\)/;
const PY_WEAK_RANDOM_RX =
  /\brandom\.(?:random|randint|randrange|choice|choices|sample|getrandbits)\s*\(/;

function isObviousPlaceholder(value: string): boolean {
  const v = value.toLowerCase();
  return (
    /^(?:changeme|your[-_ ]?(?:secret|key)|xxx+|todo|placeholder|example|<[^>]+>|\$\{[^}]+\}|process\.env)/.test(
      v,
    ) || /^[-_*x.]+$/.test(v)
  );
}

const PY_PICKLE_RX =
  /\b(?:c?Pickle|pickle|marshal|dill|_pickle)\s*\.\s*(?:loads|load)\s*\(|\bshelve\s*\.\s*open\s*\(/;
const PY_YAML_LOAD_RX = /\byaml\s*\.\s*load\s*\(/;
const PY_YAML_UNSAFE_RX = /\byaml\s*\.\s*(?:unsafe_load|full_load)\s*\(/;
const PY_YAML_SAFE_LOADER_RX = /\b(?:Safe|Base|CSafe)Loader\b/;
const NODE_DESER_RX =
  /\bunserialize\s*\(|\bserializeToJs\s*\.\s*deserialize\s*\(|\bfuncster\s*\.\s*deepDeserialize\s*\(/;
const NODE_VM_RX =
  /\bvm\s*\.\s*(?:runInNewContext|runInContext|runInThisContext|compileFunction)\s*\(/;
const EVAL_RX = /\beval\s*\(\s*([^)]*)/;
const NEW_FUNCTION_RX = /\bnew\s+Function\s*\(\s*([^)]*)/;

/** True for a pure string/number literal argument (benign `eval("1+1")`), not a dynamic one. */
function isStaticLiteralArg(argHead: string): boolean {
  const a = argHead.trim();
  if (a === "") return false;
  if (/`[^`]*\$\{/.test(a)) return false;
  return (
    /^(['"])(?:\\.|(?!\1).)*\1\s*,?$/.test(a) ||
    /^`[^`$]*`\s*,?$/.test(a) ||
    /^[\d.]+\s*,?$/.test(a)
  );
}

/** Run every crypto-misuse and unsafe-deserialization detector over one source blob. */
export function scanSourceForInsecureCode(source: string): CodeSecurityHit[] {
  const hits: CodeSecurityHit[] = [];
  const add = (
    line: number,
    text: string,
    hit: Omit<CodeSecurityHit, "line" | "snippet">,
  ): void => {
    hits.push({ ...hit, line: line + 1, snippet: snippetOf(text) });
  };
  const source_lines = lines(source);
  for (let i = 0; i < source_lines.length; i++) {
    const line = source_lines[i]!;
    if (isCommentLine(line)) continue;

    const weakHash = WEAK_HASH_RX.exec(line);
    if (weakHash) {
      const algo = (weakHash[1] ?? weakHash[2] ?? weakHash[3] ?? "").toLowerCase().replace("-", "");
      const isHmac = /createHmac/.test(line);
      if (isHmac || SECURITY_CONTEXT_RX.test(line))
        add(i, line, {
          detector: "weak-hash",
          category: "crypto-misuse",
          severity: "high",
          title: `Weak hash (${algo.toUpperCase()}) used for a security purpose`,
          detail: `${algo.toUpperCase()} is cryptographically broken; use SHA-256+ for integrity/signing or argon2id/scrypt/bcrypt for passwords.`,
        });
    }

    const cipherIv = CIPHER_IV_RX.exec(line);
    if (cipherIv) {
      add(i, line, {
        detector: "hardcoded-key",
        category: "crypto-misuse",
        severity: "critical",
        title: "Hardcoded encryption key and IV passed to createCipheriv",
        detail:
          "A literal key and IV let anyone with the source decrypt, and a static IV defeats semantic security. Load the key from a secret manager and use a fresh random IV.",
      });
    } else {
      const hmacSecret = HMAC_SECRET_RX.exec(line);
      const secretAssign = SECRET_ASSIGN_RX.exec(line);
      if (
        hmacSecret &&
        !isObviousPlaceholder(hmacSecret[2]!) &&
        shannonEntropy(hmacSecret[2]!) >= 2.5
      )
        add(i, line, {
          detector: "hardcoded-key",
          category: "crypto-misuse",
          severity: "high",
          title: "Hardcoded signing/HMAC secret in source",
          detail:
            "A literal signing secret lets anyone with source access forge tokens. Load it from an environment variable or secret manager at runtime.",
        });
      else if (
        secretAssign &&
        !isObviousPlaceholder(secretAssign[2]!) &&
        shannonEntropy(secretAssign[2]!) >= 3.0 &&
        secretAssign[2]!.length >= 12
      )
        add(i, line, {
          detector: "hardcoded-key",
          category: "crypto-misuse",
          severity: "high",
          title: "Hardcoded secret/key literal assigned in source",
          detail:
            "A high-entropy literal assigned to a secret-named identifier cannot be rotated without a code change. Move it to a secret manager.",
        });
    }

    if (ECB_RX.test(line))
      add(i, line, {
        detector: "ecb-mode",
        category: "crypto-misuse",
        severity: "high",
        title: "Block cipher used in ECB mode",
        detail:
          "ECB maps identical plaintext blocks to identical ciphertext, leaking structure. Use an authenticated mode such as AES-256-GCM.",
      });

    if (JWT_NONE_RX.test(line))
      add(i, line, {
        detector: "jwt-alg-confusion",
        category: "crypto-misuse",
        severity: "critical",
        title: "JWT `alg: none` accepted (unsigned-token forgery)",
        detail:
          "Accepting `none` lets an attacker forge an unsigned token with arbitrary claims. Pin an explicit single-algorithm allow-list.",
      });
    else if (JWT_MIXED_FAMILY_RX.test(line))
      add(i, line, {
        detector: "jwt-alg-confusion",
        category: "crypto-misuse",
        severity: "critical",
        title: "JWT verify allows both HMAC and asymmetric algorithms (alg confusion)",
        detail:
          "Mixing HS* and RS/ES/PS* in the allow-list enables the HS-vs-RS confusion forgery. Restrict it to the one algorithm you sign with.",
      });
    else if (JWT_VERIFY_RX.test(line)) {
      const window = [line, source_lines[i + 1] ?? "", source_lines[i + 2] ?? ""].join("\n");
      if (!/\balgorithms?\s*[:=]/i.test(window))
        add(i, line, {
          detector: "jwt-alg-confusion",
          category: "crypto-misuse",
          severity: "high",
          title: "jwt.verify called without an `algorithms` allow-list",
          detail:
            "Without a pinned allow-list the library trusts the token header's `alg`, enabling `alg:none` and HS-vs-RS forgery. Pass `{ algorithms: [...] }`.",
        });
    }

    if (
      (MATH_RANDOM_RX.test(line) || PY_WEAK_RANDOM_RX.test(line)) &&
      SECURITY_CONTEXT_RX.test(line)
    )
      add(i, line, {
        detector: "predictable-rng",
        category: "crypto-misuse",
        severity: "high",
        title: "Predictable RNG used to derive a secret",
        detail:
          "A non-cryptographic PRNG is used on a security-sensitive value, making it guessable. Use a CSPRNG (crypto.randomBytes / Python secrets).",
      });

    if (PY_PICKLE_RX.test(line))
      add(i, line, {
        detector: "python-pickle",
        category: "unsafe-deserialization",
        severity: "critical",
        title: "Python pickle/marshal/dill deserialization of untrusted data",
        detail:
          "These deserializers execute arbitrary code via `__reduce__`; there is no safe mode. Use a data-only format (JSON) for untrusted input.",
      });

    const bareYaml = PY_YAML_LOAD_RX.test(line) && !PY_YAML_SAFE_LOADER_RX.test(line);
    if (PY_YAML_UNSAFE_RX.test(line) || bareYaml)
      add(i, line, {
        detector: "python-unsafe-yaml",
        category: "unsafe-deserialization",
        severity: "high",
        title: "Unsafe YAML deserialization (PyYAML default/unsafe loader)",
        detail:
          "The default PyYAML loader can instantiate arbitrary objects (RCE). Use `yaml.safe_load()` or `Loader=yaml.SafeLoader`.",
      });

    if (NODE_DESER_RX.test(line))
      add(i, line, {
        detector: "node-insecure-deserialize",
        category: "unsafe-deserialization",
        severity: "critical",
        title: "Insecure JS deserialization library (`unserialize` / funcster)",
        detail:
          "Function-rehydrating deserializers (node-serialize, funcster) execute embedded functions (RCE). Use JSON.parse and validate the shape.",
      });
    else if (NODE_VM_RX.test(line))
      add(i, line, {
        detector: "node-vm-eval",
        category: "code-injection",
        severity: "high",
        title: "Node `vm` code-evaluation sink (sandbox-escape-prone)",
        detail:
          "The `vm` module is not a security boundary and is trivially escapable. Do not run untrusted code; use an out-of-process isolate if you must.",
      });

    const evalArg = EVAL_RX.exec(line);
    if (evalArg && !isStaticLiteralArg(evalArg[1]!))
      add(i, line, {
        detector: "dynamic-code-exec",
        category: "code-injection",
        severity: "high",
        title: "Dynamic `eval()` of a non-literal expression",
        detail:
          "`eval` on a dynamically-built string executes attacker-influenced code. Replace it with the specific operation (JSON.parse, a dispatch object).",
      });
    else {
      const fnArg = NEW_FUNCTION_RX.exec(line);
      if (fnArg && !isStaticLiteralArg(fnArg[1]!))
        add(i, line, {
          detector: "dynamic-code-exec",
          category: "code-injection",
          severity: "high",
          title: "Dynamic `new Function()` body built from a non-literal",
          detail:
            "`new Function` compiles a runtime string like `eval`. A dynamic body runs input-derived code. Use a static function or dispatch table.",
        });
    }
  }
  return hits;
}
