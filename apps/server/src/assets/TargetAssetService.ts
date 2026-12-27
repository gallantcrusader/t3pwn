import {
  TargetAsset,
  TargetAssetCounts,
  TargetAssetCountsInput,
  TargetAssetError,
  TargetAssetId,
  TargetAssetListInput,
  TargetAssetListResult,
  TargetAssetUpsertInput,
  TargetCompany,
  TargetCompanyId,
  TargetCompanyScopeInput,
  TargetCompanyScopeKind,
  type TargetAssetInput,
  type TargetAssetType,
} from "@t3tools/contracts/targetAsset";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assetDslToSql, parseAssetDsl } from "./AssetDsl.ts";

export class TargetAssetService extends Context.Service<
  TargetAssetService,
  {
    readonly upsert: (
      input: TargetAssetUpsertInput,
    ) => Effect.Effect<TargetAsset[], TargetAssetError>;
    readonly list: (
      input: TargetAssetListInput,
    ) => Effect.Effect<TargetAssetListResult, TargetAssetError>;
    readonly counts: (
      input: TargetAssetCountsInput,
    ) => Effect.Effect<TargetAssetCounts, TargetAssetError>;
    readonly get: (id: TargetAssetId) => Effect.Effect<TargetAsset, TargetAssetError>;
    readonly listCompanies: () => Effect.Effect<TargetCompany[], TargetAssetError>;
    readonly addCompanyScope: (
      input: TargetCompanyScopeInput,
    ) => Effect.Effect<TargetCompany, TargetAssetError>;
  }
>()("t3/assets/TargetAssetService") {}

const isTargetAssetError = Schema.is(TargetAssetError);
const storageError = (cause: unknown) =>
  isTargetAssetError(cause) ? cause : new TargetAssetError({ reason: "storage", cause });

const withStorageErrors = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, TargetAssetError, R> => Effect.mapError(effect, storageError);

interface TargetAssetRow {
  readonly id: string;
  readonly type: TargetAssetType;
  readonly company_id: string | null;
  readonly company_source: "explicit" | "scope";
  readonly domain: string | null;
  readonly root_domain: string | null;
  readonly ip: string | null;
  readonly c_segment: string | null;
  readonly port: number | null;
  readonly icp: string | null;
  readonly bound_domains_json: string;
  readonly open_ports_json: string;
  readonly record_type: string | null;
  readonly record_value_json: string;
  readonly bundle_id: string | null;
  readonly app_name: string | null;
  readonly category: string | null;
  readonly app_description: string | null;
  readonly url: string | null;
  readonly service_type: string | null;
  readonly service_name: string | null;
  readonly favicon_mmh3: string | null;
  readonly status_code: number | null;
  readonly content_length: number | null;
  readonly page_title: string | null;
  readonly technologies_json: string;
  readonly auth_json: string;
  readonly method: string | null;
  readonly params_json: string;
  readonly extra_json: string;
  readonly created_at: string;
  readonly last_seen: string;
  readonly updated_at: string;
}

const decodeAsset = Schema.decodeUnknownEffect(TargetAsset);
const decodeCompany = Schema.decodeUnknownEffect(TargetCompany);

const jsonText = (value: unknown): string => JSON.stringify(value);

const parseJson = <A>(text: string, fallback: A): A => {
  try {
    return JSON.parse(text) as A;
  } catch {
    return fallback;
  }
};

const toAsset = (row: TargetAssetRow): Effect.Effect<TargetAsset, TargetAssetError> =>
  decodeAsset({
    id: row.id,
    type: row.type,
    companyId: row.company_id,
    companySource: row.company_source,
    domain: row.domain,
    rootDomain: row.root_domain,
    ip: row.ip,
    cSegment: row.c_segment,
    port: row.port,
    icp: row.icp,
    boundDomains: parseJson(row.bound_domains_json, []),
    openPorts: parseJson(row.open_ports_json, []),
    recordType: row.record_type,
    recordValue: parseJson(row.record_value_json, []),
    bundleId: row.bundle_id,
    appName: row.app_name,
    category: row.category,
    appDescription: row.app_description,
    url: row.url,
    serviceType: row.service_type,
    serviceName: row.service_name,
    faviconMmh3: row.favicon_mmh3,
    statusCode: row.status_code,
    contentLength: row.content_length,
    pageTitle: row.page_title,
    technologies: parseJson(row.technologies_json, []),
    auth: parseJson(row.auth_json, []),
    method: row.method,
    params: parseJson(row.params_json, []),
    extra: parseJson(row.extra_json, {}),
    createdAt: row.created_at,
    lastSeen: row.last_seen,
    updatedAt: row.updated_at,
  }).pipe(Effect.mapError(storageError));

const normalizeCompanyKey = (name: string) => name.trim().toLowerCase();

const inferScopeKind = (raw: string): TargetCompanyScopeKind => {
  const value = raw.trim();
  if (/^https?:\/\//i.test(value)) return "keyword";
  if (/^[0-9a-f:.]+(\/\d+)?$/i.test(value)) {
    return value.includes("/") ? "cidr" : "ip";
  }
  if (/^[\p{L}\p{N}._-]+$/u.test(value) && value.includes(".")) return "domain";
  return "keyword";
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;

  const requireProject = Effect.fn("TargetAssetService.requireProject")(function* (
    projectId: ProjectId,
  ) {
    const rows = yield* sql`SELECT project_id FROM projection_projects
      WHERE project_id = ${projectId} AND deleted_at IS NULL`;
    if (rows.length === 0) return yield* new TargetAssetError({ reason: "not-found" });
  });

  const findExisting = Effect.fn("TargetAssetService.findExisting")(function* (
    input: TargetAssetInput,
  ) {
    let rows: ReadonlyArray<TargetAssetRow>;
    switch (input.type) {
      case "root_domain":
        rows = yield* sql<TargetAssetRow>`SELECT * FROM target_assets
          WHERE type = 'root_domain' AND domain = ${input.domain ?? ""}`;
        break;
      case "subdomain":
        rows = yield* sql<TargetAssetRow>`SELECT * FROM target_assets
          WHERE type = 'subdomain' AND domain = ${input.domain ?? ""}
            AND COALESCE(record_type, '') = ${input.recordType ?? ""}`;
        break;
      case "ip":
        rows = yield* sql<TargetAssetRow>`SELECT * FROM target_assets
          WHERE type = 'ip' AND ip = ${input.ip ?? ""}`;
        break;
      case "app":
        rows =
          input.bundleId !== undefined && input.bundleId !== null
            ? yield* sql<TargetAssetRow>`SELECT * FROM target_assets
                WHERE type = 'app' AND bundle_id = ${input.bundleId}`
            : yield* sql<TargetAssetRow>`SELECT * FROM target_assets
                WHERE type = 'app' AND app_name = ${input.appName ?? ""} AND bundle_id IS NULL`;
        break;
      case "service":
        rows =
          input.serviceType === "http"
            ? yield* sql<TargetAssetRow>`SELECT * FROM target_assets
                WHERE type = 'service' AND service_type = 'http' AND url = ${input.url ?? ""}`
            : yield* sql<TargetAssetRow>`SELECT * FROM target_assets
                WHERE type = 'service' AND service_type = 'other'
                  AND COALESCE(domain, '') = ${input.domain ?? ""}
                  AND COALESCE(ip, '') = ${input.ip ?? ""}
                  AND COALESCE(port, 0) = ${input.port ?? 0}
                  AND COALESCE(service_name, '') = ${input.serviceName ?? ""}`;
        break;
      case "endpoint":
        rows = yield* sql<TargetAssetRow>`SELECT * FROM target_assets
          WHERE type = 'endpoint' AND url = ${input.url ?? ""} AND COALESCE(method, '') = ${input.method ?? ""}`;
        break;
    }
    return rows[0] === undefined
      ? Option.none<TargetAsset>()
      : Option.some(yield* toAsset(rows[0]));
  });

  const appendUnique = (left: ReadonlyArray<string>, right: ReadonlyArray<string> | undefined) =>
    right === undefined ? [...left] : [...new Set([...left, ...right])];

  const mergeInput = (existing: TargetAsset | null, input: TargetAssetInput): TargetAssetInput => {
    if (existing === null) return input;
    return {
      ...input,
      companyId: input.companyId ?? existing.companyId,
      companySource: existing.companySource,
      domain: input.domain ?? existing.domain,
      rootDomain: input.rootDomain ?? existing.rootDomain,
      ip: input.ip ?? existing.ip,
      cSegment: input.cSegment ?? existing.cSegment,
      port: input.port ?? existing.port,
      icp: input.icp ?? existing.icp,
      boundDomains: appendUnique(existing.boundDomains, input.boundDomains),
      openPorts: input.openPorts ?? existing.openPorts,
      recordType: input.recordType ?? existing.recordType,
      recordValue: appendUnique(existing.recordValue, input.recordValue),
      bundleId: input.bundleId ?? existing.bundleId,
      appName: input.appName ?? existing.appName,
      category: input.category ?? existing.category,
      appDescription: input.appDescription ?? existing.appDescription,
      url: input.url ?? existing.url,
      serviceType: input.serviceType ?? existing.serviceType,
      serviceName: input.serviceName ?? existing.serviceName,
      faviconMmh3: input.faviconMmh3 ?? existing.faviconMmh3,
      statusCode: input.statusCode ?? existing.statusCode,
      contentLength: input.contentLength ?? existing.contentLength,
      pageTitle: input.pageTitle ?? existing.pageTitle,
      technologies: appendUnique(existing.technologies, input.technologies),
      auth: input.auth ?? existing.auth,
      method: input.method ?? existing.method,
      params: input.params ?? existing.params,
      extra: { ...existing.extra, ...input.extra },
    };
  };

  const upsertOne = Effect.fn("TargetAssetService.upsertOne")(function* (input: TargetAssetInput) {
    const existing = yield* findExisting(input);
    const existingAsset = Option.getOrNull(existing);
    const merged = mergeInput(existingAsset, input);
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = existingAsset?.id ?? TargetAssetId.make(yield* random.uuidV4());
    const createdAt = existingAsset?.createdAt ?? now;

    if (existingAsset !== null) {
      yield* sql`UPDATE target_assets SET
        company_id = ${merged.companyId ?? null}, company_source = ${merged.companySource ?? "explicit"},
        domain = ${merged.domain ?? null}, root_domain = ${merged.rootDomain ?? null},
        ip = ${merged.ip ?? null}, c_segment = ${merged.cSegment ?? null}, port = ${merged.port ?? null},
        icp = ${merged.icp ?? null}, bound_domains_json = ${jsonText(merged.boundDomains ?? [])},
        open_ports_json = ${jsonText(merged.openPorts ?? [])}, record_type = ${merged.recordType ?? null},
        record_value_json = ${jsonText(merged.recordValue ?? [])}, bundle_id = ${merged.bundleId ?? null},
        app_name = ${merged.appName ?? null}, category = ${merged.category ?? null},
        app_description = ${merged.appDescription ?? null}, url = ${merged.url ?? null},
        service_type = ${merged.serviceType ?? null}, service_name = ${merged.serviceName ?? null},
        favicon_mmh3 = ${merged.faviconMmh3 ?? null}, status_code = ${merged.statusCode ?? null},
        content_length = ${merged.contentLength ?? null}, page_title = ${merged.pageTitle ?? null},
        technologies_json = ${jsonText(merged.technologies ?? [])},
        auth_json = ${jsonText(merged.auth ?? [])}, method = ${merged.method ?? null},
        params_json = ${jsonText(merged.params ?? [])}, extra_json = ${jsonText(merged.extra ?? {})},
        last_seen = ${now}, updated_at = ${now}
        WHERE id = ${id}`;
    } else {
      yield* sql`INSERT INTO target_assets (
        id, type, company_id, company_source, domain, root_domain, ip, c_segment, port, icp,
        bound_domains_json, open_ports_json, record_type, record_value_json, bundle_id, app_name,
        category, app_description, url, service_type, service_name, favicon_mmh3, status_code,
        content_length, page_title, technologies_json, auth_json, method, params_json, extra_json,
        created_at, last_seen, updated_at
      ) VALUES (
        ${id}, ${merged.type}, ${merged.companyId ?? null}, ${merged.companySource ?? "explicit"},
        ${merged.domain ?? null}, ${merged.rootDomain ?? null}, ${merged.ip ?? null},
        ${merged.cSegment ?? null}, ${merged.port ?? null}, ${merged.icp ?? null},
        ${jsonText(merged.boundDomains ?? [])}, ${jsonText(merged.openPorts ?? [])},
        ${merged.recordType ?? null}, ${jsonText(merged.recordValue ?? [])},
        ${merged.bundleId ?? null}, ${merged.appName ?? null}, ${merged.category ?? null},
        ${merged.appDescription ?? null}, ${merged.url ?? null}, ${merged.serviceType ?? null},
        ${merged.serviceName ?? null}, ${merged.faviconMmh3 ?? null}, ${merged.statusCode ?? null},
        ${merged.contentLength ?? null}, ${merged.pageTitle ?? null},
        ${jsonText(merged.technologies ?? [])}, ${jsonText(merged.auth ?? [])},
        ${merged.method ?? null}, ${jsonText(merged.params ?? [])},
        ${jsonText(merged.extra ?? {})}, ${createdAt}, ${now}, ${now}
      )`;
    }

    return TargetAssetId.make(id);
  });

  const upsert = Effect.fn("TargetAssetService.upsert")(function* (input: TargetAssetUpsertInput) {
    if (input.projectId !== undefined) yield* withStorageErrors(requireProject(input.projectId));
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          const assets: TargetAsset[] = [];
          for (const item of input.assets) {
            const id = yield* upsertOne(item);
            if (input.projectId !== undefined) {
              yield* sql`INSERT INTO project_asset_links (project_id, asset_id, first_seen)
              VALUES (${input.projectId}, ${id}, ${now})
              ON CONFLICT(project_id, asset_id) DO NOTHING`;
            }
            if (input.assessmentId !== undefined) {
              yield* sql`INSERT INTO assessment_assets (assessment_id, asset_id, source)
              VALUES (${input.assessmentId}, ${id}, 'agent')
              ON CONFLICT(assessment_id, asset_id) DO NOTHING`;
            }
            const rows = yield* withStorageErrors(
              sql<TargetAssetRow>`SELECT * FROM target_assets WHERE id = ${id}`,
            );
            if (input.assessmentId !== undefined) {
              const identity =
                rows[0]?.domain ??
                rows[0]?.ip ??
                rows[0]?.url ??
                rows[0]?.app_name ??
                rows[0]?.bundle_id ??
                id;
              yield* sql`INSERT INTO assessment_targets
                (id, assessment_id, kind, value, asset_id, source, reason, created_at)
                VALUES (${yield* random.uuidV4()}, ${input.assessmentId}, 'asset', ${identity},
                  ${id}, 'auto', 'Discovered target asset', ${now})
                ON CONFLICT(assessment_id, kind, value) DO NOTHING`;
            }
            assets.push(yield* toAsset(rows[0]!));
          }
          return assets;
        }),
      ),
    );
  });

  const list = Effect.fn("TargetAssetService.list")(function* (input: TargetAssetListInput) {
    return yield* withStorageErrors(
      Effect.gen(function* () {
        const limit = input.limit ?? 50;
        const offset = input.offset ?? 0;
        const query = input.query?.trim();
        const conditions: string[] = [];
        const params: unknown[] = [];
        if (input.projectId !== undefined) {
          conditions.push(
            "EXISTS (SELECT 1 FROM project_asset_links l WHERE l.asset_id = a.id AND l.project_id = ?)",
          );
          params.push(input.projectId);
        }
        if (input.assessmentId !== undefined) {
          conditions.push(
            "EXISTS (SELECT 1 FROM assessment_assets aa WHERE aa.asset_id = a.id AND aa.assessment_id = ?)",
          );
          params.push(input.assessmentId);
        }
        if (input.type !== undefined) {
          conditions.push("a.type = ?");
          params.push(input.type);
        }
        if (input.companyId !== undefined) {
          conditions.push("a.company_id = ?");
          params.push(input.companyId);
        }
        if (query !== undefined && query.length > 0) {
          conditions.push(
            "(a.domain LIKE ? OR a.ip LIKE ? OR a.url LIKE ? OR a.app_name LIKE ? OR a.page_title LIKE ?)",
          );
          const pattern = `%${query}%`;
          params.push(pattern, pattern, pattern, pattern, pattern);
        }
        if (input.dsl !== undefined && input.dsl.trim().length > 0) {
          const parsed = yield* Effect.try({
            try: () => assetDslToSql(parseAssetDsl(input.dsl!)),
            catch: (cause) => new TargetAssetError({ reason: "invalid", cause }),
          });
          conditions.push(...parsed.conditions);
          params.push(...parsed.params);
        }
        const where = conditions.length === 0 ? "" : ` WHERE ${conditions.join(" AND ")}`;
        const totalRows = yield* sql.unsafe<{ readonly total: number }>(
          `SELECT COUNT(*) AS total FROM target_assets a${where}`,
          params as ReadonlyArray<unknown>,
        );
        const rows = yield* sql.unsafe<TargetAssetRow>(
          `SELECT * FROM target_assets a${where} ORDER BY a.last_seen DESC, a.id LIMIT ? OFFSET ?`,
          [...params, limit, offset] as ReadonlyArray<unknown>,
        );
        const assets = yield* Effect.forEach(rows, toAsset);
        return { assets, total: totalRows[0]?.total ?? 0 };
      }),
    );
  }, NodeSqliteClient.readOnly);

  const counts = Effect.fn("TargetAssetService.counts")(function* (input: TargetAssetCountsInput) {
    yield* withStorageErrors(requireProject(input.projectId));
    const rows = yield* withStorageErrors(
      sql<{ readonly type: string; readonly count: number }>`
        SELECT a.type, COUNT(*) AS count
        FROM target_assets a
        JOIN project_asset_links l ON l.asset_id = a.id
        WHERE l.project_id = ${input.projectId}
        GROUP BY a.type`,
    );
    const companyRows = yield* withStorageErrors(
      sql<{ readonly company_id: string; readonly name: string; readonly count: number }>`
        SELECT c.id AS company_id, c.name, COUNT(*) AS count
        FROM target_assets a
        JOIN project_asset_links l ON l.asset_id = a.id
        JOIN target_companies c ON c.id = a.company_id
        WHERE l.project_id = ${input.projectId}
        GROUP BY c.id, c.name
        ORDER BY count DESC, c.name`,
    );
    const byType: Record<string, number> = {
      root_domain: 0,
      subdomain: 0,
      ip: 0,
      app: 0,
      service: 0,
      endpoint: 0,
    };
    for (const row of rows) byType[row.type] = row.count;
    return {
      total: rows.reduce((sum, row) => sum + row.count, 0),
      byType,
      companies: companyRows.map((row) => ({
        companyId: TargetCompanyId.make(row.company_id),
        name: row.name,
        count: row.count,
      })),
    };
  }, NodeSqliteClient.readOnly);

  const get = Effect.fn("TargetAssetService.get")(function* (id: TargetAssetId) {
    const rows = yield* withStorageErrors(
      sql<TargetAssetRow>`SELECT * FROM target_assets WHERE id = ${id}`,
    );
    if (rows[0] === undefined) return yield* new TargetAssetError({ reason: "not-found" });
    return yield* toAsset(rows[0]);
  }, NodeSqliteClient.readOnly);

  const listCompanies = Effect.fn("TargetAssetService.listCompanies")(function* () {
    const rows = yield* withStorageErrors(
      sql`SELECT * FROM target_companies ORDER BY name COLLATE NOCASE`,
    );
    return yield* Effect.forEach(rows, (row) =>
      decodeCompany({
        id: row.id,
        name: row.name,
        nkey: row.nkey,
        logo: row.logo,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }).pipe(Effect.mapError(storageError)),
    );
  }, NodeSqliteClient.readOnly);

  const addCompanyScope = Effect.fn("TargetAssetService.addCompanyScope")(function* (
    input: TargetCompanyScopeInput,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const nkey = normalizeCompanyKey(input.company);
    return yield* withStorageErrors(
      sql.withTransaction(
        Effect.gen(function* () {
          const existing = yield* sql<{
            readonly id: string;
            readonly name: string;
            readonly nkey: string;
            readonly logo: string | null;
            readonly created_at: string;
            readonly updated_at: string;
          }>`
            SELECT * FROM target_companies WHERE nkey = ${nkey}`;
          const companyId = TargetCompanyId.make(existing[0]?.id ?? (yield* random.uuidV4()));
          if (existing[0] === undefined) {
            yield* sql`INSERT INTO target_companies (id, name, nkey, logo, created_at, updated_at)
            VALUES (${companyId}, ${input.company.trim()}, ${nkey}, ${input.logo ?? null}, ${now}, ${now})`;
          }
          const added: string[] = [];
          for (const raw of input.scope.split(/\r?\n/)) {
            const value = raw.trim();
            if (value.length === 0 || added.includes(value)) continue;
            const kind = inferScopeKind(value);
            yield* sql`INSERT INTO company_scope_rules
            (id, company_id, kind, value, raw, net_start, net_end, reason, created_at)
            VALUES (${yield* random.uuidV4()}, ${companyId}, ${kind}, ${value}, ${value}, NULL, NULL, ${input.reason}, ${now})
            ON CONFLICT(company_id, kind, value) DO NOTHING`;
            added.push(value);
          }
          const rows = yield* sql`SELECT * FROM target_companies WHERE id = ${companyId}`;
          return yield* decodeCompany({
            id: rows[0]!.id,
            name: rows[0]!.name,
            nkey: rows[0]!.nkey,
            logo: rows[0]!.logo,
            createdAt: rows[0]!.created_at,
            updatedAt: rows[0]!.updated_at,
          }).pipe(Effect.mapError(storageError));
        }),
      ),
    );
  });

  return TargetAssetService.of({ upsert, list, counts, get, listCompanies, addCompanyScope });
});

export const layer = Layer.effect(TargetAssetService, make);
