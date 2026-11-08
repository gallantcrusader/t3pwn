import { describe, expect, it } from "vite-plus/test";

import {
  checkKnownCompromisedPackage,
  checkTyposquat,
  damerauLevenshtein,
  isTrivialInstallHook,
  referencedInstallScript,
  scanInstallText,
} from "./supplyChainHeuristics.ts";

describe("damerauLevenshtein", () => {
  it("counts a transposition as one edit", () => {
    expect(damerauLevenshtein("loadsh", "lodash")).toBe(1);
  });

  it.each([
    ["", "abc", 3],
    ["abc", "", 3],
    ["abc", "abc", 0],
    ["abc", "abd", 1],
  ] as const)("distance(%s, %s) = %d", (a, b, expected) => {
    expect(damerauLevenshtein(a, b)).toBe(expected);
  });
});

describe("checkTyposquat", () => {
  it.each([
    ["loadsh", "lodash", 1],
    ["crossenv", "cross-env", 1],
    ["reactt", "react", 1],
  ] as const)("flags %s as close to %s", (name, target, distance) => {
    expect(checkTyposquat(name)).toEqual({ target, distance });
  });

  it("does not flag an exact top-N package", () => {
    expect(checkTyposquat("lodash")).toBeNull();
  });

  it("does not flag an unrelated name", () => {
    expect(checkTyposquat("my-internal-tool")).toBeNull();
  });

  it("keeps the scope so @types packages do not collapse to a bare name", () => {
    expect(checkTyposquat("@types/node")).toBeNull();
  });
});

describe("checkKnownCompromisedPackage", () => {
  it("matches a known lineage, scope stripped", () => {
    expect(checkKnownCompromisedPackage("event-stream")?.severity).toBe("critical");
    expect(checkKnownCompromisedPackage("@scope/event-stream")?.severity).toBe("critical");
  });

  it("returns null for a clean package", () => {
    expect(checkKnownCompromisedPackage("react")).toBeNull();
  });
});

describe("install hook helpers", () => {
  it.each(["true", ": no-op", "echo hi"] as const)("treats %s as trivial", (command) => {
    expect(isTrivialInstallHook(command)).toBe(true);
  });

  it("does not treat a real command as trivial", () => {
    expect(isTrivialInstallHook("node ./install.js")).toBe(false);
  });

  it.each([
    ["node lib/install.js", "lib/install.js"],
    ["node ./loader.cjs && echo done", "./loader.cjs"],
    ["ts-node setup.mjs", "setup.mjs"],
  ] as const)("resolves the script %s runs", (command, script) => {
    expect(referencedInstallScript(command)).toBe(script);
  });

  it("returns null when no local script is run", () => {
    expect(referencedInstallScript("npm run build")).toBeNull();
  });
});

describe("scanInstallText", () => {
  it("flags base64-decoded eval and credential theft", () => {
    const matches = scanInstallText(
      "eval(atob('ZXZpbA==')); require('fs').readFileSync(process.env.NPM_TOKEN)",
      "scripts/postinstall.js",
    );
    const labels = matches.map((match) => match.label);
    expect(labels).toContain("eval() in install hook");
    expect(labels).toContain("reads NPM_TOKEN env var");
    expect(matches.every((match) => match.source === "scripts/postinstall.js")).toBe(true);
  });

  it("returns nothing for a benign build command", () => {
    expect(scanInstallText("tsc -p tsconfig.json", "package.json#scripts.install")).toEqual([]);
  });
});
