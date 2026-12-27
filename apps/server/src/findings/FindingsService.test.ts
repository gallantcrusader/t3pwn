// oxlint-disable t3code/no-mock-soup-in-tests -- git, workflow and evidence edges are doubled so launches are observed without real repos or provider sessions.
import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { CommandId, ProjectId, ThreadId, TurnId } from "@t3tools/contracts/baseSchemas";
import { FindingError, FindingId, type FindingCreateInput } from "@t3tools/contracts/finding";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TargetAssetId } from "@t3tools/contracts/targetAsset";
import { TrafficExchangeId } from "@t3tools/contracts/traffic";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { findingTag, renderFindingInput } from "@t3tools/shared/securityWorkflows";
import { runMigrations } from "../persistence/Migrations.ts";
import * as SecurityWorkflows from "../securityWorkflows/SecurityWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TrafficEvidence from "../traffic/TrafficEvidenceService.ts";
import * as Findings from "./FindingsService.ts";

const projectId = ProjectId.make("project");
const otherProject = ProjectId.make("other");
const input: FindingCreateInput = {
  projectId,
  severity: "high",
  title: "Unsafe path",
  description: "User input escapes the workspace.",
  evidence: [
    {
      kind: "source" as const,
      path: "src/files.ts",
      startLine: 10,
      endLine: 12,
      snippet: "readFile(input)",
    },
  ],
  suggestedFix: "Resolve and check containment.",
};
const database = NodeSqliteClient.layer({ filename: ":memory:" });
const evidence = Layer.mock(TrafficEvidence.TrafficEvidenceService)({
  listForFinding: () => Effect.succeed([]),
  bindRefs: () => Effect.void,
});
const serviceWith = (
  git: Layer.Layer<GitVcsDriver.GitVcsDriver>,
  workflows: Layer.Layer<SecurityWorkflows.SecurityWorkflowService>,
) =>
  Findings.layer.pipe(
    Layer.provideMerge(database),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(evidence),
    Layer.provide(git),
    Layer.provide(workflows),
  );
const service = serviceWith(
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
  Layer.mock(SecurityWorkflows.SecurityWorkflowService)({}),
);
/** A workflow service whose every start "launches" the thread named by the command id. */
const makeWorkflows = () => {
  const starts: Array<SecurityWorkflows.StartInput> = [];
  const layer = Layer.mock(SecurityWorkflows.SecurityWorkflowService)({
    start: (input) =>
      Effect.sync(() => {
        starts.push(input);
        return {
          threadId: ThreadId.make(input.commandId),
          projection: undefined as never,
          resumed: false,
        };
      }),
  });
  return { starts, layer };
};
const launch = (id: FindingId, threadId: ThreadId, templateId: string) => ({
  id,
  projectId,
  templateId,
  revision: 1,
  inputs: { target: "/acme/app", scope: "Repository only." },
  commandId: CommandId.make(threadId),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.1-codex" },
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
  workspaceStrategy: { type: "root" as const },
  createdBy: "user" as const,
  creationSource: "web" as const,
});
/** A checkout at commit `base` whose later history is `log`, one `sha\u001fsubject` per line. */
const makeGit = (log: string) => {
  const calls: Array<{ readonly cwd: string; readonly args: ReadonlyArray<string> }> = [];
  const layer = Layer.mock(GitVcsDriver.GitVcsDriver)({
    execute: (input) =>
      Effect.sync(() => {
        calls.push({ cwd: input.cwd, args: input.args });
        return {
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdout: input.args[0] === "rev-parse" ? "base\n" : log,
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      }),
  });
  return { calls, layer };
};
const insertThread = Effect.fn("test.insertThread")(function* (
  threadId: ThreadId,
  worktreePath: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_threads
    (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${threadId}, ${projectId}, ${`Title of ${threadId}`}, 'codex', 'full-access', 'default',
      '2026-01-01', '2026-01-01', ${JSON.stringify({ worktreePath })})`;
});
const insertRun = Effect.fn("test.insertRun")(function* (
  threadId: ThreadId,
  ordinal: number,
  status: string,
  completedAt: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_runs
    (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
    VALUES (${`${threadId}:${ordinal}`}, ${threadId}, ${ordinal}, 'codex', ${status}, '2026-01-01',
      ${completedAt}, '{}')`;
});
const setup = Effect.gen(function* () {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  for (const id of [projectId, otherProject]) {
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${id}, ${id}, '/acme/app', '[]', '2026-01-01', '2026-01-01')`;
  }
  return yield* Findings.FindingsService;
});

describe("FindingsService", () => {
  it.effect(
    "persists evidence, pages summaries by severity with resolved ones last, reopens and deletes within a project",
    () =>
      Effect.gen(function* () {
        const findings = yield* setup;
        const low = yield* findings.create({ ...input, severity: "low" });
        const high = yield* findings.create(input);
        const critical = yield* findings.create({ ...input, severity: "critical" });
        const page = yield* findings.list({ projectId, limit: 2 });
        expect(page.findings.map((finding) => finding.id)).toEqual([critical.id, high.id]);
        expect(page.nextCursor).toBe(2);
        expect(page.findings[0]).not.toHaveProperty("evidence");
        expect(page.findings[0]).not.toHaveProperty("description");
        expect((yield* findings.list({ projectId, cursor: 2, limit: 2 })).findings).toEqual([low]);
        expect((yield* findings.list({ projectId: otherProject })).findings).toEqual([]);
        expect((yield* findings.get({ projectId, id: high.id })).evidence).toEqual([
          { kind: "source", ...input.evidence[0] },
        ]);
        for (const status of [
          "confirmed",
          "fixed",
          "false-positive",
          "wont-fix",
          "open",
        ] as const) {
          yield* findings.updateStatus({ projectId, id: high.id, status });
          expect((yield* findings.get({ projectId, id: high.id })).status).toBe(status);
        }
        yield* findings.updateStatus({ projectId, id: critical.id, status: "fixed" });
        expect((yield* findings.list({ projectId })).findings.map((finding) => finding.id)).toEqual(
          [high.id, low.id, critical.id],
        );
        for (const operation of [
          findings.get({ projectId: otherProject, id: high.id }),
          findings.updateStatus({ projectId: otherProject, id: high.id, status: "fixed" }),
          findings.delete({ projectId: otherProject, id: high.id }),
          findings.get({ projectId, id: FindingId.make("missing") }),
        ])
          expect((yield* operation.pipe(Effect.flip)).reason).toBe("not-found");
        yield* findings.delete({ projectId, id: high.id });
        expect((yield* findings.get({ projectId, id: high.id }).pipe(Effect.flip)).reason).toBe(
          "not-found",
        );
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE projection_projects SET deleted_at = '2026-01-02' WHERE project_id = ${projectId}`;
        expect((yield* findings.list({ projectId }).pipe(Effect.flip)).reason).toBe("not-found");
      }).pipe(Effect.provide(service)),
  );

  it.effect("validates thread and turn provenance and retains it after a thread is removed", () =>
    Effect.gen(function* () {
      const findings = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread");
      const turnId = TurnId.make("run");
      expect((yield* findings.create({ ...input, threadId }).pipe(Effect.flip)).reason).toBe(
        "invalid-reference",
      );
      expect((yield* findings.create({ ...input, turnId }).pipe(Effect.flip)).reason).toBe(
        "invalid-reference",
      );
      yield* sql`INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      VALUES (${threadId}, ${projectId}, 'Review', 'codex', 'full-access', 'default', '2026-01-01', '2026-01-01', '{}')`;
      expect(
        (yield* findings.create({ ...input, threadId, turnId }).pipe(Effect.flip)).reason,
      ).toBe("invalid-reference");
      yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${turnId}, ${threadId}, 1, 'codex', 'running', '2026-01-01', '{}')`;
      const finding = yield* findings.create({ ...input, threadId, turnId });
      expect(finding).toMatchObject({ threadId, turnId });
      expect(
        (yield* findings
          .create({ ...input, projectId: otherProject, threadId, turnId })
          .pipe(Effect.flip)).reason,
      ).toBe("invalid-reference");
      yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`;
      expect((yield* findings.get({ projectId, id: finding.id })).threadId).toBe(threadId);
    }).pipe(Effect.provide(service)),
  );
  it.effect(
    "returns the first finding when a thread repeats an idempotency key, and keeps other threads' reports apart",
    () =>
      Effect.gen(function* () {
        const findings = yield* setup;
        const threadId = ThreadId.make("thread");
        const otherThread = ThreadId.make("other-thread");
        yield* insertThread(threadId);
        yield* insertThread(otherThread);
        const keyed = { ...input, threadId, idempotencyKey: "path-escape" };
        const first = yield* findings.create(keyed);
        const retry = yield* findings.create({ ...keyed, title: "Retried with a new title" });
        expect(retry).toEqual(first);
        const elsewhere = yield* findings.create({ ...keyed, threadId: otherThread });
        const threadless = yield* findings.create({ ...input, idempotencyKey: "path-escape" });
        expect(
          yield* findings.create({ ...input, idempotencyKey: "path-escape", severity: "low" }),
        ).toEqual(threadless);
        const otherKey = yield* findings.create({ ...keyed, idempotencyKey: "another" });
        const unkeyed = yield* findings.create({ ...input, threadId });
        const ids = [first, elsewhere, threadless, otherKey, unkeyed].map((finding) => finding.id);
        expect(new Set(ids).size).toBe(5);
        expect((yield* findings.list({ projectId })).findings).toHaveLength(5);
        yield* findings.delete({ projectId, id: first.id });
        expect((yield* findings.create(keyed)).id).not.toBe(first.id);
      }).pipe(Effect.provide(service)),
  );

  it.effect(
    "merges duplicates into a primary, keeps their provenance, and restores them on unmerge or deletion",
    () =>
      Effect.gen(function* () {
        const findings = yield* setup;
        const threadId = ThreadId.make("thread");
        const turnId = TurnId.make("thread:1");
        yield* insertThread(threadId);
        yield* insertRun(threadId, 1, "completed");
        // Reports a second apart, so "also reported by" has an order to keep.
        const report = (finding: FindingCreateInput) =>
          findings.create(finding).pipe(Effect.tap(() => TestClock.adjust("1 second")));
        const primary = yield* report(input);
        const critical = yield* report({
          ...input,
          severity: "critical",
          threadId,
          turnId,
          evidence: [
            {
              kind: "source" as const,
              path: "src/open.ts",
              startLine: 4,
              endLine: 4,
              snippet: "open(input)",
            },
          ],
        });
        const low = yield* report({ ...input, severity: "low" });
        const nested = yield* report({ ...input, severity: "info" });
        const other = yield* report({ ...input, severity: "medium" });
        yield* findings.updateStatus({ projectId, id: critical.id, status: "confirmed" });
        yield* findings.merge({ projectId, id: low.id, duplicateIds: [nested.id] });

        const merged = yield* findings.merge({
          projectId,
          id: primary.id,
          duplicateIds: [critical.id, low.id, critical.id],
        });
        expect(merged).toMatchObject({ id: primary.id, duplicateCount: 3, mergedInto: null });
        // The primary keeps its own place in the order; its duplicates are not separate rows.
        expect((yield* findings.list({ projectId })).findings.map((finding) => finding.id)).toEqual(
          [primary.id, other.id],
        );
        const detail = yield* findings.get({ projectId, id: primary.id });
        expect(detail.duplicates.map((duplicate) => duplicate.id)).toEqual([
          critical.id,
          low.id,
          nested.id,
        ]);
        expect(detail.duplicates[0]).toMatchObject({
          threadId,
          turnId,
          threadTitle: "Title of thread",
          severity: "critical",
          createdAt: critical.createdAt,
          evidence: [
            {
              kind: "source" as const,
              path: "src/open.ts",
              startLine: 4,
              endLine: 4,
              snippet: "open(input)",
            },
          ],
        });
        expect(detail.duplicates[1]).toMatchObject({ threadId: null, threadTitle: null });
        expect(yield* findings.get({ projectId, id: critical.id })).toMatchObject({
          mergedInto: primary.id,
          duplicates: [],
        });

        for (const [operation, reason] of [
          [
            findings.merge({ projectId, id: primary.id, duplicateIds: [primary.id] }),
            "invalid-merge",
          ],
          [
            findings.merge({ projectId, id: critical.id, duplicateIds: [other.id] }),
            "invalid-merge",
          ],
          [
            findings.merge({
              projectId,
              id: primary.id,
              duplicateIds: [FindingId.make("missing")],
            }),
            "not-found",
          ],
          [
            findings.merge({ projectId: otherProject, id: primary.id, duplicateIds: [other.id] }),
            "not-found",
          ],
          [findings.unmerge({ projectId: otherProject, id: critical.id }), "not-found"],
        ] as const)
          expect((yield* operation.pipe(Effect.flip)).reason).toBe(reason);

        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`;
        expect((yield* findings.get({ projectId, id: primary.id })).duplicates[0]).toMatchObject({
          threadId,
          turnId,
          threadTitle: null,
        });

        const restored = yield* findings.unmerge({ projectId, id: critical.id });
        expect(restored).toEqual({ ...critical, status: "confirmed" });
        expect(yield* findings.unmerge({ projectId, id: critical.id })).toEqual(restored);
        expect((yield* findings.list({ projectId })).findings.map((finding) => finding.id)).toEqual(
          [critical.id, primary.id, other.id],
        );
        expect((yield* findings.get({ projectId, id: primary.id })).duplicateCount).toBe(2);

        yield* findings.delete({ projectId, id: primary.id });
        expect((yield* findings.list({ projectId })).findings.map((finding) => finding.id)).toEqual(
          [critical.id, other.id, low.id, nested.id],
        );
      }).pipe(Effect.provide(service)),
  );

  it.effect(
    "starts workflows from a finding, lists the runs with status and commits, and keeps a deleted thread's run as unavailable",
    () => {
      const git = makeGit("c2\u001fAdd a regression test\nc1\u001fCheck path containment\n");
      const workflows = makeWorkflows();
      return Effect.gen(function* () {
        const findings = yield* setup;
        const sql = yield* SqlClient.SqlClient;
        const rootThread = ThreadId.make("root-run");
        const worktreeThread = ThreadId.make("worktree-run");
        const idleThread = ThreadId.make("idle-run");
        yield* insertThread(rootThread);
        yield* insertRun(rootThread, 1, "failed", "2026-01-02T00:00:00.000Z");
        yield* insertRun(rootThread, 2, "completed", "2026-01-03T00:00:00.000Z");
        yield* insertThread(worktreeThread, "/worktrees/fix");
        yield* insertRun(worktreeThread, 1, "running");
        yield* insertThread(idleThread);
        const primary = yield* findings.create(input);
        const duplicate = yield* findings.create(input);
        const key = { projectId, id: primary.id };

        expect(
          (yield* findings
            .startWorkflow(launch(FindingId.make("missing"), rootThread, "fix-candidate"))
            .pipe(Effect.flip)).reason,
        ).toBe("not-found");
        expect(workflows.starts).toEqual([]);
        expect(
          (yield* findings.startWorkflow(launch(primary.id, rootThread, "fix-candidate"))).threadId,
        ).toBe(rootThread);
        // The thread is tagged with its finding and gets the finding as it is now.
        expect(workflows.starts[0]).toMatchObject({
          tags: [findingTag(primary.id)],
          inputs: {
            target: "/acme/app",
            finding: renderFindingInput(yield* findings.get(key)),
          },
        });
        expect(workflows.starts[0]?.inputs.finding).toContain("src/files.ts:10-12");
        // A retried start records nothing new, and typed text is kept as typed.
        yield* findings.startWorkflow({
          ...launch(primary.id, rootThread, "fix-candidate"),
          inputs: { target: "/acme/app", scope: "Repository only.", finding: "Typed by the user." },
        });
        expect(workflows.starts[1]?.inputs.finding).toBe("Typed by the user.");
        yield* findings.startWorkflow(launch(primary.id, worktreeThread, "finding-verification"));
        yield* findings.startWorkflow(launch(duplicate.id, idleThread, "finding-verification"));
        // A workflow whose thread cannot be linked still starts; it only has no run on the finding.
        expect(
          (yield* findings.startWorkflow(
            launch(primary.id, ThreadId.make("unlinked"), "fix-candidate"),
          )).threadId,
        ).toBe("unlinked");
        yield* sql`UPDATE finding_workflow_runs SET started_at = '2026-01-0' || CASE thread_id
          WHEN ${rootThread} THEN '1' WHEN ${worktreeThread} THEN '2' ELSE '3' END`;
        expect(
          git.calls.filter((call) => call.args[0] === "rev-parse").map((call) => call.cwd),
        ).toEqual(["/acme/app", "/acme/app", "/worktrees/fix", "/acme/app"]);
        expect(yield* sql`SELECT COUNT(*) AS runs FROM finding_workflow_runs`).toEqual([
          { runs: 3 },
        ]);
        git.calls.length = 0;

        const commits = [
          { sha: "c2", subject: "Add a regression test" },
          { sha: "c1", subject: "Check path containment" },
        ];
        expect((yield* findings.get(key)).workflowRuns).toEqual([
          {
            threadId: worktreeThread,
            templateId: "finding-verification",
            startedAt: "2026-01-02",
            threadTitle: "Title of worktree-run",
            status: "working",
            commits,
          },
          {
            threadId: rootThread,
            templateId: "fix-candidate",
            startedAt: "2026-01-01",
            threadTitle: "Title of root-run",
            status: "completed",
            commits,
          },
        ]);
        // The shared checkout counts commits only up to the thread's last run; a worktree is the run's own.
        expect(git.calls).toEqual([
          {
            cwd: "/worktrees/fix",
            args: ["log", "--format=%H%x1f%s", "--max-count=20", "base..HEAD"],
          },
          {
            cwd: "/acme/app",
            args: [
              "log",
              "--format=%H%x1f%s",
              "--max-count=20",
              "--until=2026-01-03T00:00:00.000Z",
              "base..HEAD",
            ],
          },
        ]);

        yield* findings.merge({ ...key, duplicateIds: [duplicate.id] });
        yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-01-04' WHERE thread_id = ${rootThread}`;
        yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ${worktreeThread}`;
        git.calls.length = 0;
        expect((yield* findings.get(key)).workflowRuns).toEqual([
          {
            threadId: idleThread,
            templateId: "finding-verification",
            startedAt: "2026-01-03",
            threadTitle: "Title of idle-run",
            status: "idle",
            commits,
          },
          {
            threadId: worktreeThread,
            templateId: "finding-verification",
            startedAt: "2026-01-02",
            threadTitle: null,
            status: "unavailable",
            commits: [],
          },
          {
            threadId: rootThread,
            templateId: "fix-candidate",
            startedAt: "2026-01-01",
            threadTitle: null,
            status: "unavailable",
            commits: [],
          },
        ]);
        expect(git.calls).toHaveLength(1);

        yield* findings.delete(key);
        expect((yield* findings.get({ projectId, id: duplicate.id })).workflowRuns).toHaveLength(1);
        expect(yield* sql`SELECT thread_id FROM finding_workflow_runs`).toEqual([
          { thread_id: idleThread },
        ]);
      }).pipe(Effect.provide(serviceWith(git.layer, workflows.layer)));
    },
  );
  it.effect("links findings to project assets and filters by asset", () =>
    Effect.gen(function* () {
      const findings = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const assetId = TargetAssetId.make("asset-login");
      yield* sql`INSERT INTO target_assets
        (id, type, domain, created_at, last_seen, updated_at)
        VALUES (${assetId}, 'root_domain', 'login.example.com', '2026-01-01', '2026-01-01', '2026-01-01')`;
      yield* sql`INSERT INTO project_asset_links (project_id, asset_id, first_seen)
        VALUES (${projectId}, ${assetId}, '2026-01-01')`;

      const finding = yield* findings.create({ ...input, assetIds: [assetId] });
      expect((yield* findings.get({ projectId, id: finding.id })).assetIds).toEqual([assetId]);
      expect((yield* findings.list({ projectId, assetId })).findings.map((f) => f.id)).toEqual([
        finding.id,
      ]);
      expect(
        (yield* findings.list({ projectId, assetId: TargetAssetId.make("other") })).findings,
      ).toEqual([]);
      expect((yield* findings.list({ projectId, severity: "low" })).findings).toEqual([]);
      expect(
        (yield* findings.list({ projectId, severity: "high" })).findings.map((f) => f.id),
      ).toEqual([finding.id]);

      const invalid = yield* findings
        .create({ ...input, assetIds: [TargetAssetId.make("missing-asset")] })
        .pipe(Effect.flip);
      expect(invalid.reason).toBe("invalid-reference");
    }).pipe(Effect.provide(service)),
  );
  it.effect(
    "writes notification events in the finding's own transaction, and none for a rolled-back create or an unchanged status",
    () =>
      Effect.gen(function* () {
        const findings = yield* setup;
        const sql = yield* SqlClient.SqlClient;
        const events = () =>
          sql<{
            readonly findingId: string;
            readonly type: string;
            readonly severity: string;
            readonly snapshot: string;
          }>`SELECT finding_id AS "findingId", type, severity, snapshot_json AS "snapshot"
            FROM notification_events ORDER BY rowid`;
        const primary = yield* findings.create(input);
        const duplicate = yield* findings.create({ ...input, severity: "low" });
        yield* findings.updateStatus({ projectId, id: primary.id, status: "confirmed" });
        yield* findings.updateStatus({ projectId, id: primary.id, status: "confirmed" });
        yield* findings.merge({ projectId, id: primary.id, duplicateIds: [duplicate.id] });
        yield* findings.unmerge({ projectId, id: duplicate.id });
        const rows = (yield* events()).map((row) => ({
          ...row,
          snapshot: JSON.parse(row.snapshot),
        }));
        expect(rows.map((row) => [row.findingId, row.type, row.severity])).toEqual([
          [primary.id, "finding.created", "high"],
          [duplicate.id, "finding.created", "low"],
          [primary.id, "finding.status_changed", "high"],
          [duplicate.id, "finding.status_changed", "low"],
          [duplicate.id, "finding.status_changed", "low"],
        ]);
        expect(rows[0]!.snapshot).toMatchObject({
          title: input.title,
          severity: "high",
          status: "open",
          assetIds: [],
        });
        expect(rows[2]!.snapshot).toMatchObject({
          status: "confirmed",
          previousStatus: "open",
          transition: "status",
        });
        expect(rows[3]!.snapshot).toMatchObject({ transition: "merged", mergedInto: primary.id });
        expect(rows[4]!.snapshot).toMatchObject({ transition: "unmerged", mergedInto: null });
      }).pipe(Effect.provide(service)),
  );

  it.effect("leaves no notification event when the finding's transaction fails", () =>
    Effect.gen(function* () {
      const findings = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const failed = yield* findings
        .create({ ...input, trafficRefs: [TrafficExchangeId.make(1)] })
        .pipe(Effect.flip);
      expect(failed.reason).toBe("invalid-reference");
      expect(yield* sql`SELECT id FROM project_findings`).toEqual([]);
      expect(yield* sql`SELECT id FROM notification_events`).toEqual([]);
    }).pipe(
      Effect.provide(
        Findings.layer.pipe(
          Layer.provideMerge(database),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            Layer.mock(TrafficEvidence.TrafficEvidenceService)({
              listForFinding: () => Effect.succeed([]),
              bindRefs: () => Effect.fail(new FindingError({ reason: "invalid-reference" })),
            }),
          ),
          Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
          Layer.provide(Layer.mock(SecurityWorkflows.SecurityWorkflowService)({})),
        ),
      ),
    ),
  );
});
