import type { TargetAssetType } from "@t3tools/contracts/targetAsset";
import * as Schema from "effect/Schema";

export type AssetDslOperator = "eq" | "neq" | "contains" | "gt" | "gte" | "lt" | "lte";

export interface AssetDslClause {
  readonly field: AssetDslField;
  readonly operator: AssetDslOperator;
  readonly value: string;
}

export type AssetDslField =
  | "type"
  | "domain"
  | "root_domain"
  | "ip"
  | "csegment"
  | "port"
  | "icp"
  | "url"
  | "service_type"
  | "service_name"
  | "app"
  | "tech"
  | "title"
  | "company";

const ASSET_TYPES: ReadonlySet<string> = new Set<TargetAssetType>([
  "root_domain",
  "subdomain",
  "ip",
  "app",
  "service",
  "endpoint",
]);

const FIELDS: ReadonlySet<string> = new Set<AssetDslField>([
  "type",
  "domain",
  "root_domain",
  "ip",
  "csegment",
  "port",
  "icp",
  "url",
  "service_type",
  "service_name",
  "app",
  "tech",
  "title",
  "company",
]);

const OPERATORS: Readonly<Record<string, AssetDslOperator>> = {
  ":": "contains",
  "~": "contains",
  "=": "eq",
  "!=": "neq",
  ">": "gt",
  ">=": "gte",
  "<": "lt",
  "<=": "lte",
};

export class AssetDslError extends Schema.TaggedError<AssetDslError>()("AssetDslError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const token = /([a-z_]+)\s*(!=|>=|<=|=|~|:|>|<)\s*("([^"]*)"|'([^']*)'|[^\s]+)/gi;

/** Parses a small, deterministic inventory query language. Clauses are ANDed. */
export function parseAssetDsl(input: string): AssetDslClause[] {
  const clauses: AssetDslClause[] = [];
  const rest = input.replace(/\bAND\b/gi, " ");
  let lastIndex = 0;
  for (const match of rest.matchAll(token)) {
    const between = rest.slice(lastIndex, match.index);
    if (between.trim().length > 0) {
      throw new AssetDslError({ detail: `Unexpected token near "${between.trim()}".` });
    }
    lastIndex = match.index + match[0].length;
    const field = match[1]!.toLowerCase();
    if (!FIELDS.has(field)) {
      throw new AssetDslError({ detail: `Unknown asset field "${field}".` });
    }
    const operator = OPERATORS[match[2]!]!;
    const value = (match[4] ?? match[5] ?? match[3]!).trim();
    if (value.length === 0) {
      throw new AssetDslError({ detail: `Missing value for "${field}".` });
    }
    if (field === "type" && !ASSET_TYPES.has(value)) {
      throw new AssetDslError({ detail: `Unknown asset type "${value}".` });
    }
    if (field === "port" && !/^\d+$/.test(value)) {
      throw new AssetDslError({ detail: "The port filter must be a number." });
    }
    clauses.push({ field: field as AssetDslField, operator, value });
  }
  if (lastIndex < rest.length && rest.slice(lastIndex).trim().length > 0) {
    throw new AssetDslError({ detail: `Unexpected token near "${rest.slice(lastIndex).trim()}".` });
  }
  if (clauses.length === 0) {
    throw new AssetDslError({ detail: "The asset query is empty." });
  }
  return clauses;
}

/** Maps parsed clauses onto the target_assets table. Values are always bound parameters. */
export function assetDslToSql(clauses: ReadonlyArray<AssetDslClause>): {
  readonly conditions: string[];
  readonly params: unknown[];
} {
  const conditions: string[] = [];
  const params: unknown[] = [];
  for (const clause of clauses) {
    if (clause.field === "company") {
      conditions.push(
        clause.operator === "neq"
          ? "a.company_id NOT IN (SELECT id FROM target_companies WHERE name LIKE ?)"
          : "a.company_id IN (SELECT id FROM target_companies WHERE name LIKE ?)",
      );
      params.push(clause.operator === "contains" ? `%${clause.value}%` : clause.value);
      continue;
    }
    if (clause.field === "app") {
      const pattern = clause.operator === "contains" ? `%${clause.value}%` : clause.value;
      const comparison = clause.operator === "neq" ? "NOT LIKE" : "LIKE";
      conditions.push(`(a.app_name ${comparison} ? OR a.bundle_id ${comparison} ?)`);
      params.push(pattern, pattern);
      continue;
    }
    if (clause.field === "tech") {
      conditions.push("a.technologies_json LIKE ?");
      params.push(`%${clause.value}%`);
      continue;
    }
    if (clause.field === "title") {
      const pattern = clause.operator === "contains" ? `%${clause.value}%` : clause.value;
      const comparison = clause.operator === "neq" ? "NOT LIKE" : "LIKE";
      conditions.push(`a.page_title ${comparison} ?`);
      params.push(pattern);
      continue;
    }
    const column = {
      type: "a.type",
      domain: "a.domain",
      root_domain: "a.root_domain",
      ip: "a.ip",
      csegment: "a.c_segment",
      port: "a.port",
      icp: "a.icp",
      url: "a.url",
      service_type: "a.service_type",
      service_name: "a.service_name",
    }[clause.field]!;
    switch (clause.operator) {
      case "contains":
        conditions.push(`${column} LIKE ?`);
        params.push(`%${clause.value}%`);
        break;
      case "eq":
        conditions.push(`${column} = ?`);
        params.push(clause.value);
        break;
      case "neq":
        conditions.push(`${column} IS NOT ?`);
        params.push(clause.value);
        break;
      case "gt":
      case "gte":
      case "lt":
      case "lte": {
        const comparison = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[clause.operator];
        conditions.push(`${column} ${comparison} ?`);
        params.push(Number(clause.value));
        break;
      }
    }
  }
  return { conditions, params };
}
