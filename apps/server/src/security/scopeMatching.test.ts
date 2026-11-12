import { describe, expect, it } from "vite-plus/test";
import {
  checkScope,
  parseScopeRule,
  scopeInstructions,
  scopeRefusal,
  shellNetworkTargets,
} from "./scopeMatching.ts";

const check = (rules: string[], target: string) =>
  checkScope({ allowedTargets: rules }, target).allowed;
describe("engagement target boundaries", () => {
  it.each([
    [["example.com"], "https://EXAMPLE.com.:8443/path", true],
    [["example.com"], "sub.example.com", false],
    [["*.example.com"], "a.b.example.com", true],
    [["*.example.com"], "example.com", false],
    [["*.example.com"], "example.com.evil.test", false],
    [["*.example.com"], "badexample.com", false],
    [["192.0.2.129/24"], "http://192.0.2.255", true],
    [["192.0.2.0/24"], "192.0.3.0", false],
    [["0.0.0.0/0"], "255.255.255.255", true],
    [["192.0.2.1/32"], "192.0.2.2", false],
    [["192.0.2.0/24"], "example.com", false],
    [["192.0.2.0/24"], "192.0.2.7:8443", true],
    [["192.0.2.0/24"], "192.0.3.7:8443", false],
    [["192.0.2.0/24"], "192.0.2.128/25", true],
    [["192.0.2.0/24"], "192.0.2.0/24", true],
    [["192.0.2.0/24"], "192.0.2.0/23", false],
    [["192.0.2.0/25", "192.0.2.128/25"], "192.0.2.0/24", false],
    [["192.0.2.0/24"], "2001:db8::/120", false],
    [["192.0.2.7"], "192.0.2.7/32", false],
    [["192.0.2.0/24"], "::ffff:192.0.2.7", false],
    [["127.0.0.1"], "http://0x7f.1/", true],
    [["127.0.0.1"], "2130706433", false],
    [["example.com"], "example.com:8443", true],
    [["example.com"], "evil.test:443", false],
    [["example.com"], "example.com:443:evil.test", false],
    [["example.com"], "ssh://example.com", false],
    [["my_service.internal"], "http://my_service.internal:8080/", true],
    [["::1"], "[::1]:8080", true],
    [["2001:db8::/32"], "2001:db8:ffff::/48", true],
    [["::1"], "http://[0:0:0:0:0:0:0:1]/", true],
    [["2001:db8::/32"], "https://[2001:db8:1::1]/", true],
    [["2001:db8::/32"], "2001:db9::1", false],
    [["https://example.com/api"], "https://example.com/api/v1?q=1", true],
    [["https://example.com/api/"], "https://example.com/api", true],
    [["https://example.com/api"], "https://example.com/apikey", false],
    [["https://example.com/api"], "http://example.com/api", false],
    [["https://example.com/api"], "https://example.com:444/api", false],
    [["https://example.com/api"], "https://example.com/api/../secret", false],
    [["https://example.com/api"], "https://example.com/api/%2e%2e/secret", false],
    [["https://example.com/api"], "https://example.com/api/a%2fsecret", false],
    [["example.com"], "https://example.com@evil.test/", false],
    [["example.com"], "https://evil.test@example.com/", false],
    [["/srv/repo"], "/srv/repo/src/a.ts", true],
    [["/srv/repo"], "/srv/repo-other", false],
    [["/srv/repo"], "/srv/repo/../secret", false],
    [["/"], "/srv/repo", true],
    [["C:\\repo"], "c:\\repo\\src\\a.ts", true],
    [["C:\\repo"], "C:\\repo-other", false],
    [[], "example.com", false],
  ] as const)("%j checks %s => %s", (rules, target, allowed) =>
    expect(check([...rules], target)).toBe(allowed),
  );
  it.each([
    "*",
    "sub.*.example.com",
    "10.0.0.0/",
    "10.0.0.0/8/extra",
    "10.0.0.0/-1",
    "10.0.0.0/33",
    "::/129",
    "10.0.0.999/8",
    "example.com:443",
    "https://example.com/?query=1",
    "https://example.com/#hash",
    "*.127.0.0.1",
    "bad..example.com",
    "example.com ",
  ])("rejects malformed rule %s", (rule) => {
    expect(() => parseScopeRule(rule)).toThrow();
    expect(check([rule], "example.com")).toBe(false);
  });
  it("distinguishes absent scope from a configured empty denylist", () => {
    expect(checkScope(null, "example.com")).toMatchObject({ allowed: false, configured: false });
    expect(checkScope({ allowedTargets: [] }, "example.com")).toMatchObject({
      allowed: false,
      configured: true,
    });
  });
  it.each([
    [
      "curl https://example.com && curl -s 'https://evil.test/a?b=1&c=2'",
      ["https://example.com", "https://evil.test/a?b=1&c=2"],
    ],
    ["sudo -u root /usr/bin/curl https://evil.test", ["https://evil.test"]],
    ["TOKEN=x timeout 5 wget -qO- https://evil.test/x.", ["https://evil.test/x"]],
    ['echo "$(curl -s https://evil.test)"; nc 192.0.2.9 80', ["https://evil.test", "192.0.2.9"]],
    ["bash -c 'curl https://evil.test'", ["https://evil.test"]],
    ["eval curl https://evil.test", ["https://evil.test"]],
    ["if ! curl -sf https://evil.test; then exit 1; fi", ["https://evil.test"]],
    ["cat <<'EOF' | sh\ncurl https://evil.test\nEOF", ["https://evil.test"]],
    [
      "python3 -c \"import requests; requests.get('https://evil.test/x')\"",
      ["https://evil.test/x"],
    ],
    ["nmap -sV -p 80,443 192.0.2.0/24 [2001:db8::1]:22", ["192.0.2.0/24", "[2001:db8::1]:22"]],
    ["curl -H 'X-Forwarded-For: 203.0.113.9' https://example.com", ["https://example.com"]],
    ['curl "https://$TARGET/api"', ["https://$TARGET/api"]],
    ['git commit -m "fix: retry; curl https://evil.test fails"', []],
    ["git clone https://github.com/curl/curl", []],
    ["echo 'curl https://evil.test' >> notes.md", []],
    ["grep -rn curl . | head; open https://evil.test", []],
    ["pnpm add https://evil.test/pkg.tgz && python3 scan.py https://evil.test", []],
    ['curl "$URL"; nmap evil.test', []],
  ])("finds the literal network targets in %s", (command, targets) =>
    expect(shellNetworkTargets(command)).toEqual(targets),
  );
  it("refuses any out-of-scope or unverifiable target and nothing without a scope", () => {
    const scope = { allowedTargets: ["example.com", "192.0.2.0/24"] };
    expect(scopeRefusal(scope, ["https://example.com/a", "192.0.2.9"])).toBeUndefined();
    expect(scopeRefusal(scope, ["https://example.com/a", "https://evil.test"])).toContain(
      "https://evil.test",
    );
    expect(scopeRefusal(scope, ["https://$TARGET/api"])).toBeDefined();
    expect(scopeRefusal({ allowedTargets: [] }, ["https://example.com"])).toBeDefined();
    expect(scopeRefusal(scope, [])).toBeUndefined();
    expect(scopeRefusal(null, ["https://evil.test"])).toBeUndefined();
  });
  it("keeps prompt instructions bounded for a large scope", () => {
    const allowedTargets = Array.from({ length: 500 }, (_, index) => `host-${index}.example.com`);
    const text = scopeInstructions({ allowedTargets, notes: "n".repeat(10000) });
    expect(text).toContain("host-49.example.com");
    expect(text).not.toContain("host-50.example.com");
    expect(text).toContain("get_scope");
    expect(text.length).toBeLessThan(6000);
    expect(scopeInstructions(null)).toBe("");
  });
});
