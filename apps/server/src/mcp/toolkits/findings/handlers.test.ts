// oxlint-disable t3code/no-mock-soup-in-tests -- These suites double provider/thread/network services while running the tested service on real SQLite; Story.make would require unrelated runtime layers.
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FindingId } from "@t3tools/contracts/finding";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Tool from "effect/ai/Tool";
import * as Findings from "../../../findings/FindingsService.ts";
import * as FindingRetest from "../../../findings/FindingRetestService.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as SecurityWorkflows from "../../../securityWorkflows/SecurityWorkflowService.ts";
import * as TrafficEvidence from "../../../traffic/TrafficEvidenceService.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as Testkit from "../../McpToolAccess.testkit.ts";
import * as Handlers from "./handlers.ts";
import { FindingsToolkit } from "./tools.ts";

const report = {
  severity: "high" as const,
  title: "Unsafe path",
  description: "Escapes the root.",
  evidence: [
    {
      kind: "source" as const,
      path: "src/files.ts",
      startLine: 2,
      endLine: 3,
      snippet: "readFile(path)",
    },
  ],
  suggestedFix: "Validate the path.",
};

const idOf = Schema.decodeUnknownSync(Schema.Struct({ id: FindingId }));

it("decodes MCP finding inputs and rejects malformed evidence, priorities and statuses", () => {
  const decode = Schema.decodeUnknownSync(FindingsToolkit.tools.report_finding.parametersSchema);
  expect(decode(report)).toEqual(report);
  for (const input of [
    { ...report, severity: "urgent" },
    { ...report, title: " " },
    { ...report, evidence: [{ ...report.evidence[0], startLine: 0 }] },
    { ...report, evidence: [{ ...report.evidence[0], startLine: 4 }] },
    { ...report, evidence: [{ ...report.evidence[0], snippet: "x".repeat(16001) }] },
  ])
    expect(() => decode(input)).toThrow();
  const update = Schema.decodeUnknownSync(
    FindingsToolkit.tools.update_finding_status.parametersSchema,
  );
  expect(() => update({ id: "finding", status: "verified" })).toThrow();
  const list = Schema.decodeUnknownSync(FindingsToolkit.tools.list_findings.parametersSchema);
  expect(() => list({ limit: 101 })).toThrow();
  expect(decode({ ...report, idempotencyKey: "path-escape" })).toMatchObject({
    idempotencyKey: "path-escape",
  });
  expect(() => decode({ ...report, idempotencyKey: " " })).toThrow();
  const merge = Schema.decodeUnknownSync(FindingsToolkit.tools.merge_findings.parametersSchema);
  expect(merge({ id: "primary", duplicateIds: ["duplicate"] })).toEqual({
    id: "primary",
    duplicateIds: ["duplicate"],
  });
  for (const input of [{ id: "primary" }, { id: "primary", duplicateIds: [] }])
    expect(() => merge(input)).toThrow();
  for (const tool of Object.values(FindingsToolkit.tools))
    expect(Tool.getJsonSchema(tool).type).toBe("object");
});

it.effect(
  "attributes agent reports to the caller and refuses read-only mutations and cross-project reports",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const threadId = ThreadId.make("thread:mcp-test");
        const shell = Testkit.liveThreadShell(threadId);
        const projectId = shell.projectId;
        yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Review', '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
        yield* sql`INSERT INTO orchestration_v2_projection_threads
    (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${threadId}, ${projectId}, 'Review', 'codex', 'full-access', 'default', '2026-01-01', '2026-01-01', '{}')`;
        yield* sql`INSERT INTO orchestration_v2_projection_runs
    (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
    VALUES (${shell.activeRunId}, ${threadId}, 1, 'codex', 'running', '2026-01-01', '{}')`;
        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("findings-test"),
          requestNamespace: "findings-test",
          issuedAt: 0,
          capabilities: new Set(["orchestration"]),
          client: undefined,
          thread: {
            threadId,
            providerSessionId: "session",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
        };
        const dependencies = Layer.mergeAll(
          Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
          Testkit.liveThreadsLayer,
          Layer.mock(FindingRetest.FindingRetestService)({}),
          Layer.mock(PeerForwarding.PeerForwarding)({}),
        );
        const toolkit = yield* FindingsToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(Handlers.layer).pipe(Layer.provide(dependencies)),
          ),
        );
        const reported = yield* toolkit
          .handle("report_finding", report)
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
        const result = reported.at(-1)?.result;
        expect(result).toMatchObject({
          projectId,
          threadId,
          turnId: shell.activeRunId,
          status: "open",
        });
        const call = <Name extends keyof typeof FindingsToolkit.tools>(
          name: Name,
          input: Parameters<typeof toolkit.handle<Name>>[1],
        ) =>
          toolkit.handle(name, input).pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.provide(dependencies),
            Effect.map((parts) => parts.at(-1)?.result as Record<string, unknown> | undefined),
          );
        const listed = yield* call("list_findings", {});
        expect(listed).toMatchObject({ findings: [result] });
        // A retried report returns the first finding; a second review of the issue adds another.
        const keyed = yield* call("report_finding", { ...report, idempotencyKey: "path-escape" });
        expect(yield* call("report_finding", { ...report, idempotencyKey: "path-escape" })).toEqual(
          keyed,
        );
        const primaryId = idOf(result).id;
        const duplicateId = idOf(keyed).id;
        // An agent reads the evidence it needs to judge a duplicate, then merges and can undo it.
        expect(yield* call("get_finding", { id: duplicateId })).toMatchObject({
          id: duplicateId,
          description: report.description,
          evidence: report.evidence,
          suggestedFix: report.suggestedFix,
        });
        expect(
          yield* call("merge_findings", { id: primaryId, duplicateIds: [duplicateId] }),
        ).toMatchObject({ id: primaryId, duplicateCount: 1 });
        expect(yield* call("list_findings", {})).toMatchObject({
          findings: [{ id: primaryId, duplicateCount: 1 }],
        });
        expect(yield* call("get_finding", { id: primaryId })).toMatchObject({
          duplicates: [{ id: duplicateId, threadId, evidence: report.evidence }],
          workflowRuns: [],
        });
        expect(
          yield* call("merge_findings", { id: duplicateId, duplicateIds: [primaryId] }),
        ).toMatchObject({ _tag: "FindingError", reason: "invalid-merge" });
        expect(yield* call("unmerge_finding", { id: duplicateId })).toMatchObject({
          id: duplicateId,
          mergedInto: null,
        });
        expect(yield* call("list_findings", {})).toMatchObject({
          findings: expect.arrayContaining([
            expect.objectContaining({ id: duplicateId }),
            expect.objectContaining({ id: primaryId, duplicateCount: 0 }),
          ]),
        });
        yield* call("merge_findings", { id: primaryId, duplicateIds: [duplicateId] });
        const forbidden = yield* toolkit
          .handle("report_finding", { ...report, projectId: ProjectId.make("other") })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
        expect(forbidden.at(-1)?.result).toMatchObject({ code: "invalid_request" });
        const readOnlyScope = {
          ...scope,
          thread: undefined,
          client: { sessionId: "reader", label: "Reader", access: "read-only" as const },
        };
        const readOnlyDependencies = Layer.merge(
          dependencies,
          Layer.succeed(McpInvocationContext.McpInvocationContext, readOnlyScope),
        );
        const reader = yield* FindingsToolkit.pipe(
          Effect.provide(
            McpToolAccess.HandlersLayer.layer(Handlers.layer).pipe(
              Layer.provide(readOnlyDependencies),
            ),
          ),
        );
        const denied = yield* reader
          .handle("report_finding", { ...report, projectId })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(readOnlyDependencies));
        expect(denied.at(-1)?.result).toMatchObject({ code: "capability_denied" });
        for (const [name, input] of [
          ["merge_findings", { projectId, id: primaryId, duplicateIds: [duplicateId] }],
          ["unmerge_finding", { projectId, id: duplicateId }],
        ] as const) {
          const refused = yield* reader
            .handle(name, input)
            .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(readOnlyDependencies));
          expect(refused.at(-1)?.result).toMatchObject({ code: "capability_denied" });
        }
        const read = yield* reader
          .handle("get_finding", { projectId, id: primaryId })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(readOnlyDependencies));
        expect(read.at(-1)?.result).toMatchObject({ duplicates: [{ id: duplicateId }] });
        expect(
          (yield* (yield* Findings.FindingsService).list({ projectId })).findings,
        ).toHaveLength(1);
      }),
    ).pipe(
      Effect.provide(
        Findings.layer.pipe(
          Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            Layer.mock(TrafficEvidence.TrafficEvidenceService)({
              listForFinding: () => Effect.succeed([]),
              bindRefs: () => Effect.void,
            }),
          ),
          Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
          Layer.provide(Layer.mock(SecurityWorkflows.SecurityWorkflowService)({})),
        ),
      ),
    ),
);
