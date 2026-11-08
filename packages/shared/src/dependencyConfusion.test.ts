import { describe, expect, it } from "vite-plus/test";

import { isInternalPackageName } from "./dependencyConfusion.ts";

describe("isInternalPackageName", () => {
  it("matches a configured scope by prefix", () => {
    expect(isInternalPackageName("@acme/widgets", ["@acme"], [])).toBe(true);
    expect(isInternalPackageName("@acme/widgets", ["@acme/"], [])).toBe(true);
  });

  it("matches an exact internal package name, case-insensitively", () => {
    expect(isInternalPackageName("Internal-Lib", [], ["internal-lib"])).toBe(true);
  });

  it("does not match a public scope or unrelated name", () => {
    expect(isInternalPackageName("@other/widgets", ["@acme"], [])).toBe(false);
    expect(isInternalPackageName("lodash", ["@acme"], ["internal-lib"])).toBe(false);
  });

  it("does not match a scope that is only a substring", () => {
    expect(isInternalPackageName("@acmecorp/x", ["@acme"], [])).toBe(false);
  });
});
