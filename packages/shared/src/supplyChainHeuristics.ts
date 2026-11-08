/**
 * Deterministic supply-chain heuristics: pure functions over package names and
 * already-read script text (no network, FS, or model), unit-tested on fixtures.
 * Ported from the 0 security harness (0sec-labs/0, MIT OR Apache-2.0).
 */

export type SupplyChainSeverity = "critical" | "high" | "medium" | "low";

/** Severity order for ranking findings, highest blast radius first. */
export const SUPPLY_CHAIN_SEVERITY_ORDER: Readonly<Record<SupplyChainSeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/**
 * High-traffic npm packages that are common typosquat targets. Static so the
 * oracle has no network dependency; refresh against npm's most-depended list.
 */
const TYPOSQUAT_TARGETS: ReadonlyArray<string> = [
  "lodash",
  "react",
  "react-dom",
  "axios",
  "express",
  "vue",
  "next",
  "moment",
  "underscore",
  "request",
  "chalk",
  "commander",
  "debug",
  "minimist",
  "yargs",
  "dotenv",
  "uuid",
  "bluebird",
  "async",
  "redux",
  "mongoose",
  "tslib",
  "rxjs",
  "webpack",
  "vite",
  "rollup",
  "esbuild",
  "babel",
  "prettier",
  "eslint",
  "typescript",
  "jquery",
  "bootstrap",
  "jest",
  "vitest",
  "mocha",
  "chai",
  "supertest",
  "nock",
  "sinon",
  "fastify",
  "koa",
  "hapi",
  "nestjs",
  "nuxt",
  "svelte",
  "ember",
  "angular",
  "solid",
  "preact",
  "lit",
  "stencil",
  "qwik",
  "remix",
  "winston",
  "morgan",
  "passport",
  "jsonwebtoken",
  "bcrypt",
  "argon2",
  "cors",
  "helmet",
  "multer",
  "body-parser",
  "cookie-parser",
  "ws",
  "socket.io",
  "puppeteer",
  "playwright",
  "sharp",
  "jimp",
  "cheerio",
  "jsdom",
  "marked",
  "markdown-it",
  "handlebars",
  "ejs",
  "pug",
  "nunjucks",
  "mustache",
  "formidable",
  "busboy",
  "fast-csv",
  "csv-parser",
  "xml2js",
  "fast-xml-parser",
  "node-forge",
  "crypto-js",
  "nanoid",
  "validator",
  "joi",
  "zod",
  "ajv",
  "yup",
  "ramda",
  "date-fns",
  "dayjs",
  "luxon",
  "node-fetch",
  "got",
  "ky",
  "undici",
  "graphql",
  "swr",
  "zustand",
  "jotai",
  "immer",
  "lodash-es",
  "pino",
  "rimraf",
  "globby",
  "cross-env",
  "prisma",
  "drizzle-orm",
  "sequelize",
  "typeorm",
];

const TYPOSQUAT_TARGETS_SET = new Set(TYPOSQUAT_TARGETS);

/**
 * Damerau-Levenshtein edit distance (insert/delete/substitute/transpose).
 * Transposition is what rates `loadsh` → `lodash` as one edit, not two.
 */
export function damerauLevenshtein(a: string, b: string): number {
  const an = a.length;
  const bn = b.length;
  if (an === 0) return bn;
  if (bn === 0) return an;
  const dp = Array.from({ length: an + 1 }, () => new Array<number>(bn + 1).fill(0));
  for (let i = 0; i <= an; i++) dp[i]![0] = i;
  for (let j = 0; j <= bn; j++) dp[0]![j] = j;
  for (let i = 1; i <= an; i++) {
    for (let j = 1; j <= bn; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i]![j] = Math.min(dp[i]![j]!, dp[i - 2]![j - 2]! + 1);
      }
    }
  }
  return dp[an]![bn]!;
}

export interface TyposquatHit {
  readonly target: string;
  readonly distance: number;
}

/**
 * The closest top-N package within edit distance 2, or null. The scope is kept
 * (not stripped) so `@types/node` does not collapse to `node` and false-match.
 */
export function checkTyposquat(packageName: string): TyposquatHit | null {
  const name = packageName.toLowerCase();
  if (TYPOSQUAT_TARGETS_SET.has(name)) return null;
  let best: TyposquatHit | null = null;
  for (const target of TYPOSQUAT_TARGETS) {
    if (Math.abs(target.length - name.length) > 2) continue;
    const distance = damerauLevenshtein(name, target);
    if (distance <= 2 && (best === null || distance < best.distance)) {
      best = { target, distance };
      if (distance === 1) break;
    }
  }
  return best;
}

export interface KnownCompromiseHit {
  readonly severity: SupplyChainSeverity;
  readonly summary: string;
  readonly references: ReadonlyArray<string>;
}

/**
 * Package-lineage memory for historically compromised npm packages. Captures
 * lineage risk, not proof the current tarball is malicious: compromised
 * releases are usually yanked, which erases the signal from fresh installs.
 */
const KNOWN_COMPROMISED_PACKAGES: Readonly<Record<string, KnownCompromiseHit>> = {
  "event-stream": {
    severity: "critical",
    summary:
      "Shipped a malicious dependency chain through the flatmap-stream backdoor in a compromised release line.",
    references: ["https://github.com/advisories/GHSA-mh6f-8j2x-4483"],
  },
  "ua-parser-js": {
    severity: "critical",
    summary:
      "Published hijacked releases delivering a credential-stealing and cryptomining payload.",
    references: ["https://github.com/advisories?query=ua-parser-js"],
  },
  colors: {
    severity: "high",
    summary: "Maintainer-published sabotage releases that broke downstream consumers.",
    references: ["https://github.com/Marak/colors.js/issues/285"],
  },
  coa: {
    severity: "critical",
    summary: "Compromised releases carried a malicious install-time payload.",
    references: ["https://github.com/advisories?query=coa"],
  },
  rc: {
    severity: "critical",
    summary: "Compromised releases carried a malicious install-time stealer payload.",
    references: ["https://github.com/advisories?query=rc+npm"],
  },
  "eslint-scope": {
    severity: "critical",
    summary: "A compromised release exfiltrated npm credentials.",
    references: ["https://github.com/advisories?query=eslint-scope"],
  },
  "bigchaindb-driver": {
    severity: "critical",
    summary: "A compromised release lineage carried a malicious post-install payload.",
    references: ["https://security.snyk.io/"],
  },
  "circle.js": {
    severity: "critical",
    summary: "Reported as an infostealer-style malicious package lineage in 2024.",
    references: ["https://socket.dev/"],
  },
};

/** Looks up a package name against the known-compromise list, scope stripped. */
export function checkKnownCompromisedPackage(packageName: string): KnownCompromiseHit | null {
  const name = packageName.replace(/^@[^/]+\//, "").toLowerCase();
  return KNOWN_COMPROMISED_PACKAGES[name] ?? null;
}

/** npm lifecycle hooks that run on every install and are the payload vector. */
export const INSTALL_HOOK_NAMES: ReadonlyArray<string> = ["preinstall", "install", "postinstall"];

const SUSPICIOUS_INSTALL_PATTERNS: ReadonlyArray<{ readonly rx: RegExp; readonly label: string }> =
  [
    { rx: /\beval\s*\(/i, label: "eval() in install hook" },
    { rx: /\bnew\s+Function\s*\(/i, label: "new Function() in install hook" },
    { rx: /\batob\s*\(/i, label: "atob() base64 decode in install hook" },
    {
      rx: /Buffer\.from\s*\(\s*['"`][A-Za-z0-9+/=]{40,}['"`]\s*,\s*['"`]base64['"`]/i,
      label: "long base64 blob decoded in install hook",
    },
    { rx: /\bchild_process\b/, label: "child_process spawned in install hook" },
    {
      rx: /\b(?:execSync|spawnSync|exec|spawn|execFile)\s*\(/,
      label: "exec/spawn in install hook",
    },
    {
      rx: /(?:https?|http2)\s*\.\s*(?:get|post|request)\s*\(/,
      label: "outbound HTTP in install hook",
    },
    { rx: /\bfetch\s*\(/, label: "fetch() in install hook" },
    { rx: /(?:net|tls|dgram)\s*\.\s*createConnection\s*\(/, label: "raw socket in install hook" },
    { rx: /\.npmrc\b/, label: "references ~/.npmrc (npm token theft)" },
    { rx: /\.bash_history\b/, label: "references ~/.bash_history" },
    { rx: /\.aws\/credentials\b/, label: "references ~/.aws/credentials" },
    { rx: /\.ssh\/(?:id_rsa|id_ed25519|authorized_keys)\b/, label: "references SSH private keys" },
    { rx: /process\.env\.NPM_TOKEN\b/, label: "reads NPM_TOKEN env var" },
    { rx: /process\.env\.GITHUB_TOKEN\b/, label: "reads GITHUB_TOKEN env var" },
    { rx: /process\.env\.AWS_(?:ACCESS|SECRET)_KEY/, label: "reads AWS credentials from env" },
  ];

export interface SuspiciousPatternMatch {
  readonly source: string;
  readonly label: string;
  readonly snippet: string;
}

/** True for echo/no-op hooks that are benign noise rather than a real payload. */
export function isTrivialInstallHook(command: string): boolean {
  return /^(?:true|:|echo\b)/.test(command.trim());
}

/**
 * The local script file an install hook runs (`node lib/install.js`), or null.
 * Only bare/relative/absolute `.js`/`.cjs`/`.mjs` after a JS runner counts.
 */
export function referencedInstallScript(command: string): string | null {
  const match = command.match(/(?:node|tsx|ts-node)\s+([^\s;&|]+\.(?:m?js|cjs))/);
  return match?.[1] ?? null;
}

/** Scan already-read text (a hook command or a script file) for payload patterns. */
export function scanInstallText(text: string, source: string): SuspiciousPatternMatch[] {
  const matches: SuspiciousPatternMatch[] = [];
  for (const { rx, label } of SUSPICIOUS_INSTALL_PATTERNS) {
    const hit = text.match(rx);
    if (hit === null) continue;
    const index = Math.max(0, text.indexOf(hit[0]) - 40);
    matches.push({
      source,
      label,
      snippet: text
        .slice(index, index + 160)
        .replace(/\s+/g, " ")
        .trim(),
    });
  }
  return matches;
}
