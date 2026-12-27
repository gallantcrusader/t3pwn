import * as NodeDnsPromises from "node:dns/promises";

import {
  AssetEnrichInput,
  AssetEnrichResult,
  TargetAssetError,
} from "@t3tools/contracts/targetAsset";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as SqlClient from "effect/sql/SqlClient";
import * as ScopeService from "../security/ScopeService.ts";

export interface AssetEnrichmentOptions {
  readonly resolveDomain?: (domain: string) => Promise<ReadonlyArray<string>>;
  readonly probeUrl?: (url: string) => Promise<{
    readonly status: number;
    readonly contentLength: number | null;
    readonly title: string | null;
  }>;
  readonly checkScope?: (projectId: string, target: string) => Effect.Effect<boolean>;
}

export class AssetEnrichmentService extends Context.Service<
  AssetEnrichmentService,
  {
    readonly enrich: (
      input: AssetEnrichInput,
    ) => Effect.Effect<AssetEnrichResult, TargetAssetError>;
  }
>()("t3/assets/AssetEnrichmentService") {}

const isTargetAssetError = Schema.is(TargetAssetError);
const storageError = (cause: unknown) =>
  isTargetAssetError(cause) ? cause : new TargetAssetError({ reason: "storage", cause });

interface EnrichRow {
  readonly id: string;
  readonly type: string;
  readonly domain: string | null;
  readonly url: string | null;
  readonly ip: string | null;
  readonly statusCode: number | null;
  readonly contentLength: number | null;
  readonly pageTitle: string | null;
}

export const parsePageTitle = (body: string): string | null => {
  const match = /<title[^>]*>([\s\S]{1,300}?)<\/title>/i.exec(body);
  return match === null ? null : match[1]!.replace(/\s+/g, " ").trim() || null;
};

const defaultResolveDomain = async (domain: string): Promise<ReadonlyArray<string>> => {
  const records = await NodeDnsPromises.resolve(domain);
  return records.slice(0, 4);
};

const defaultProbeUrl = async (url: string) => {
  // oxlint-disable-next-line effecttsgo/global-fetch -- enrichment runs as a plain probe job, not through Effect's HTTP client layer.
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(12_000),
  });
  const body = await response.text();
  const lengthHeader = response.headers.get("content-length");
  const parsedLength = lengthHeader === null ? null : Number(lengthHeader);
  return {
    status: response.status,
    contentLength:
      parsedLength !== null && Number.isFinite(parsedLength) && parsedLength >= 0
        ? Math.trunc(parsedLength)
        : body.length,
    title: parsePageTitle(body),
  };
};

const make = Effect.fn("AssetEnrichmentService.make")(function* (
  options: AssetEnrichmentOptions = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const scope = yield* Effect.serviceOption(ScopeService.ScopeService);
  const resolveDomain = options.resolveDomain ?? defaultResolveDomain;
  const probeUrl = options.probeUrl ?? defaultProbeUrl;
  const checkScope =
    options.checkScope ??
    (Option.isNone(scope)
      ? () => Effect.succeed(true)
      : (projectId: string, target: string) =>
          scope.value.check(projectId as never, target).pipe(
            Effect.map((result) => !result.configured || result.allowed),
            Effect.orElseSucceed(() => false),
          ));
  const enrich: AssetEnrichmentService["Service"]["enrich"] = Effect.fn(
    "AssetEnrichmentService.enrich",
  )(function* (input) {
    const assessmentFilter =
      input.assessmentId === undefined
        ? sql`1 = 1`
        : sql`a.id IN (SELECT asset_id FROM assessment_assets WHERE assessment_id = ${input.assessmentId})`;
    const rows = yield* sql<EnrichRow>`
          SELECT a.id, a.type, a.domain, a.url, a.ip, a.status_code AS "statusCode",
            a.content_length AS "contentLength", a.page_title AS "pageTitle"
          FROM target_assets AS a
          JOIN project_asset_links AS l ON l.asset_id = a.id AND l.project_id = ${input.projectId}
          WHERE (a.domain IS NOT NULL OR a.url IS NOT NULL) AND ${assessmentFilter}
          ORDER BY a.last_seen DESC, a.id
          LIMIT ${input.limit ?? 50}`;
    let updated = 0;
    let skippedOutOfScope = 0;
    let failed = 0;
    for (const row of rows) {
      let nextIp: string | null = null;
      if (row.domain !== null && row.ip === null) {
        const records = yield* Effect.tryPromise({
          try: () => resolveDomain(row.domain!),
          catch: (cause) => storageError(cause),
        }).pipe(Effect.orElseSucceed(() => []));
        nextIp = records[0] ?? null;
      }
      const candidateUrl = row.url ?? (row.domain === null ? null : `https://${row.domain}`);
      let probe: {
        readonly status: number;
        readonly contentLength: number | null;
        readonly title: string | null;
      } | null = null;
      const canProbe =
        candidateUrl !== null &&
        (yield* checkScope(input.projectId, candidateUrl).pipe(Effect.orElseSucceed(() => false)));
      if (candidateUrl !== null && canProbe) {
        probe = yield* Effect.tryPromise({
          try: () => probeUrl(candidateUrl),
          catch: (cause) => storageError(cause),
        }).pipe(Effect.orElseSucceed(() => null));
        if (probe === null) failed++;
      } else if (candidateUrl !== null) {
        skippedOutOfScope++;
      }
      const changed =
        nextIp !== null ||
        probe !== null ||
        (row.statusCode === null && probe !== null) ||
        (row.pageTitle === null && probe !== null);
      if (!changed) continue;
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`UPDATE target_assets SET
              ip = COALESCE(ip, ${nextIp}),
              url = COALESCE(url, ${probe === null ? null : candidateUrl}),
              status_code = COALESCE(status_code, ${probe === null ? null : probe.status}),
              content_length = COALESCE(content_length, ${probe === null ? null : probe.contentLength}),
              page_title = COALESCE(page_title, ${probe === null ? null : probe.title}),
              updated_at = ${now}
            WHERE id = ${row.id}`;
      updated++;
    }
    return {
      checked: rows.length,
      updated,
      skippedOutOfScope,
      failed,
    };
  }, Effect.mapError(storageError));
  return AssetEnrichmentService.of({ enrich });
});

export const layerWith = (options: AssetEnrichmentOptions = {}) =>
  Layer.effect(AssetEnrichmentService, make(options));
export const layer = layerWith();
