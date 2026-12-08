import { describe, expect, it } from "@effect/vitest";
import { AssetDslError, assetDslToSql, parseAssetDsl } from "./AssetDsl.ts";

describe("AssetDsl", () => {
  it("parses typed clauses with quoted values", () => {
    expect(parseAssetDsl('type:subdomain domain~"example.com" port>=443')).toEqual([
      { field: "type", operator: "contains", value: "subdomain" },
      { field: "domain", operator: "contains", value: "example.com" },
      { field: "port", operator: "gte", value: "443" },
    ]);
  });

  it("supports AND, exact matches and inequality", () => {
    expect(parseAssetDsl("type=service AND service_type != other")).toEqual([
      { field: "type", operator: "eq", value: "service" },
      { field: "service_type", operator: "neq", value: "other" },
    ]);
  });

  it("rejects unknown fields, types and empty queries", () => {
    expect(() => parseAssetDsl("nope:value")).toThrow(AssetDslError);
    expect(() => parseAssetDsl("type:database")).toThrow(AssetDslError);
    expect(() => parseAssetDsl("")).toThrow(AssetDslError);
    expect(() => parseAssetDsl("port:not-a-number")).toThrow(AssetDslError);
  });

  it("maps clauses to bound SQL", () => {
    const parsed = parseAssetDsl('domain~"example.com" port>=443 company:"Acme"');
    expect(assetDslToSql(parsed)).toEqual({
      conditions: [
        "a.domain LIKE ?",
        "a.port >= ?",
        "a.company_id IN (SELECT id FROM target_companies WHERE name LIKE ?)",
      ],
      params: ["%example.com%", 443, "%Acme%"],
    });
  });
});
