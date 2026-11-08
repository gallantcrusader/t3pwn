import { describe, expect, it } from "vite-plus/test";

import { scanSourceForInsecureCode } from "./codeSecurityHeuristics.ts";

const detectors = (source: string) => scanSourceForInsecureCode(source).map((hit) => hit.detector);

describe("crypto-misuse detectors", () => {
  it("flags a weak hash on a security path but not a bare checksum", () => {
    expect(detectors("const h = createHash('md5').update(password).digest()")).toContain(
      "weak-hash",
    );
    expect(detectors("const etag = createHash('md5').update(fileBytes).digest('hex')")).toEqual([]);
  });

  it("flags a hardcoded key+IV passed to createCipheriv", () => {
    expect(
      detectors(
        "const c = crypto.createCipheriv('aes-256-cbc', 'hardcodedsecretkey', 'staticivvalue')",
      ),
    ).toContain("hardcoded-key");
  });

  it("flags ECB mode and JWT alg:none", () => {
    expect(detectors("const c = crypto.createCipheriv('aes-128-ecb', key, null)")).toContain(
      "ecb-mode",
    );
    expect(detectors("jwt.verify(t, k, { algorithms: ['none'] })")).toContain("jwt-alg-confusion");
  });

  it("flags jwt.verify with no allow-list", () => {
    expect(detectors("const payload = jwt.verify(token, secret)")).toContain("jwt-alg-confusion");
  });

  it("flags Math.random for a token but not for animation", () => {
    expect(detectors("const resetToken = String(Math.random())")).toContain("predictable-rng");
    expect(detectors("const offset = Math.random() * canvasWidth")).toEqual([]);
  });
});

describe("unsafe-deserialization detectors", () => {
  it("flags pickle and unsafe yaml, not safe_load", () => {
    expect(detectors("data = pickle.loads(request.body)")).toContain("python-pickle");
    expect(detectors("cfg = yaml.load(open('c.yml'))")).toContain("python-unsafe-yaml");
    expect(detectors("cfg = yaml.safe_load(open('c.yml'))")).toEqual([]);
    expect(detectors("cfg = yaml.load(s, Loader=yaml.SafeLoader)")).toEqual([]);
  });

  it("flags node-serialize and vm sinks", () => {
    expect(detectors("const o = unserialize(req.body)")).toContain("node-insecure-deserialize");
    expect(detectors("vm.runInNewContext(userCode)")).toContain("node-vm-eval");
  });

  it("flags dynamic eval but not a literal", () => {
    expect(detectors("eval(`run(${userInput})`)")).toContain("dynamic-code-exec");
    expect(detectors('const x = eval("1 + 1")')).toEqual([]);
  });
});

describe("hit shape", () => {
  it("reports line, severity, and a snippet", () => {
    const hits = scanSourceForInsecureCode("\n\ndata = pickle.loads(req.body)");
    expect(hits[0]).toMatchObject({
      line: 3,
      severity: "critical",
      category: "unsafe-deserialization",
    });
    expect(hits[0]?.snippet).toContain("pickle.loads");
  });
});
