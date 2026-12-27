// oxlint-disable t3code/no-mock-soup-in-tests -- thread launch, the engine and evidence edges are doubled so retests are observed without provider sessions.
import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { type AssessmentControlInput, type AssessmentId } from "@t3tools/contracts/assessment";
import { FindingRetestId } from "@t3tools/contracts/findingDelivery";
import { ProjectId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TargetAssetId } from "@t3tools/contracts/targetAsset";
import { type FindingCreateInput } from "@t3tools/contracts/finding";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as AssessmentEngine from "../assessments/AssessmentEngine.ts";
import * as AssessmentGraph from "../assessments/AssessmentGraphService.ts";
import * as Assessments from "../assessments/AssessmentService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as SecurityWorkflows from "../securityWorkflows/SecurityWorkflowService.ts";
import * as TrafficEvidence from "../traffic/TrafficEvidenceService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as Findings from "./FindingsService.ts";
import * as Retests from "./FindingRetestService.ts";

const projectId = ProjectId.make("project");
const assetId = TargetAssetId.make("asset-1");
const modelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-haiku-5-5",
};
const findingInput: FindingCreateInput = {
  projectId,
  severity: "high",
  title: "Admin panel without auth",
  description: "GET /admin returns the panel to anonymous users.",
  evidence: [{ kind: "text", text: "HTTP/1.1 200 OK" }],
  suggestedFix: "Require a session.",
  assetIds: [assetId],
};

type RunStatus = OrchestrationV2Run["status"];

/** Fake threads: each launched run waits on a gate the test resolves with `finish`. */
const harness = () => {
  const state = {
    launches: [] as ThreadLaunch.ThreadLaunchInput[],
    interrupts: [] as string[],
    controls: [] as AssessmentControlInput[],
    wakes: [] as AssessmentId[],
    failLaunch: false,
    gates: new Map<string, Deferred.Deferred<RunStatus>>(),
  };
  const gate = (threadId: string) => {
    const existing = state.gates.get(threadId);
    if (existing !== undefined) return existing;
    const created = Deferred.makeUnsafe<RunStatus>();
    state.gates.set(threadId, created);
    return created;
  };
  const run = (threadId: string, status: RunStatus) =>
    ({ id: RunId.make(`run:${threadId}`), ordinal: 1, status }) as OrchestrationV2Run;
  const launch = Layer.mock(ThreadLaunch.ThreadLaunchService)({
    launch: (input) =>
      state.failLaunch
        ? Effect.fail(
            new ThreadLaunch.ThreadLaunchError({
              operation: "create-thread",
              commandId: input.commandId,
              projectId: input.projectId,
              cause: "provider offline",
            }),
          )
        : Effect.sync(() => {
            state.launches.push(input);
            gate(input.threadId!);
            return {
              threadId: input.threadId!,
              projection: {
                runs: [run(input.threadId!, "running")],
              } as unknown as OrchestrationV2ThreadProjection,
              resumed: false,
            };
          }),
  });
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    waitForThread: (input) =>
      Effect.map(Deferred.await(gate(input.threadId)), (status) => ({
        threadId: input.threadId,
        run: run(input.threadId, status),
        timedOut: false,
      })),
    interruptThread: (input) =>
      Effect.gen(function* () {
        state.interrupts.push(input.threadId);
        yield* Deferred.succeed(gate(input.threadId), "interrupted");
        return { type: "no_active_run" as const };
      }),
  });
  // Resume goes through the real assessment service so the test sees the status change.
  const engine = Layer.unwrap(
    Effect.map(Assessments.AssessmentService, (assessments) =>
      Layer.mock(AssessmentEngine.AssessmentEngine)({
        control: (input) =>
          Effect.andThen(
            Effect.sync(() => state.controls.push(input)),
            assessments.control(input),
          ),
        wake: (id) => Effect.sync(() => void state.wakes.push(id)),
      }),
    ),
  );
  const findings = Findings.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(TrafficEvidence.TrafficEvidenceService)({
          listForFinding: () => Effect.succeed([]),
          bindRefs: () => Effect.void,
        }),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        Layer.mock(SecurityWorkflows.SecurityWorkflowService)({}),
      ),
    ),
  );
  const layer = Retests.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(findings, AssessmentGraph.layer, launch, threads)),
    Layer.provideMerge(engine),
    Layer.provideMerge(Assessments.layer),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    Layer.provideMerge(NodeCrypto.layer),
  );
  const finish = (threadId: string, status: RunStatus) => Deferred.succeed(gate(threadId), status);
  return { state, layer, finish };
};

/** Runs `effect` from a test-clock wake, so the watchers it releases have settled afterwards. */
const drain = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(Effect.andThen(Effect.sleep("1 millis"), effect));
    yield* TestClock.adjust("1 millis");
    return yield* Fiber.join(fiber);
  });

const setup = Effect.gen(function* () {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Acme', '/acme', '[]', '2026-01-01', '2026-01-01')`;
  yield* sql`INSERT INTO target_assets (id, type, domain, created_at, last_seen, updated_at)
    VALUES (${assetId}, 'subdomain', 'app.example.com', '2026-01-01', '2026-01-01', '2026-01-01')`;
  yield* sql`INSERT INTO project_asset_links (project_id, asset_id, first_seen)
    VALUES (${projectId}, ${assetId}, '2026-01-01')`;
  const findings = yield* Findings.FindingsService;
  const finding = yield* findings.create(findingInput);
  return { findings, finding, retests: yield* Retests.FindingRetestService, sql };
});

describe("FindingRetestService", () => {
  it.effect("runs one retest at a time and marks the finding fixed after a completed run", () => {
    const h = harness();
    return Effect.gen(function* () {
      const { findings, finding, retests } = yield* setup;
      const assessment = yield* (yield* Assessments.AssessmentService).create({
        projectId,
        title: "Portal",
        goal: "Auth bypass",
      });
      const started = yield* retests.start({
        projectId,
        findingId: finding.id,
        assessmentId: assessment.id,
        modelSelection,
      });
      expect(started.runId).toBe(`run:${started.threadId}`);
      const launched = h.state.launches[0]!;
      expect(launched.tags).toEqual([`finding:${finding.id}`, "finding-retest"]);
      expect(launched.initialMessage?.text).toContain(`retestId: ${started.retestId}`);
      expect(launched.initialMessage?.text).toContain("finding_retest_verdict");
      expect(launched.initialMessage?.text).toContain("GET /admin returns the panel");

      const second = yield* retests
        .start({ projectId, findingId: finding.id, modelSelection })
        .pipe(Effect.flip);
      expect(second.reason).toBe("conflict");
      expect(h.state.launches).toHaveLength(1);

      const verdict = {
        projectId,
        findingId: finding.id,
        retestId: started.retestId,
        verdict: "fixed" as const,
        note: "Now redirects to login.",
      };
      // The run has not completed yet, so the finding keeps its status.
      expect((yield* retests.recordVerdict(verdict)).findingStatus).toBe("open");
      expect((yield* retests.recordVerdict(verdict)).retest.verdict).toBe("fixed");
      expect(
        (yield* retests.recordVerdict({ ...verdict, verdict: "not-fixed" }).pipe(Effect.flip))
          .reason,
      ).toBe("conflict");

      yield* drain(h.finish(started.threadId, "completed"));
      expect((yield* findings.get({ projectId, id: finding.id })).status).toBe("fixed");
      const [retest] = (yield* retests.list({ projectId, findingId: finding.id })).retests;
      expect(retest).toMatchObject({
        id: started.retestId,
        assessmentId: assessment.id,
        status: "completed",
        verdict: "fixed",
        note: "Now redirects to login.",
        error: null,
      });
      const activity = yield* (yield* AssessmentGraph.AssessmentGraphService).activity({
        assessmentId: assessment.id,
      });
      expect(activity.entries.map((entry) => entry.type)).toEqual(
        expect.arrayContaining([
          "finding_retest_started",
          "finding_retest_verdict",
          "finding_retest_finished",
        ]),
      );
    }).pipe(Effect.provide(h.layer));
  });

  it.effect("keeps the status on other verdicts and refuses verdicts on failed runs", () => {
    const h = harness();
    return Effect.gen(function* () {
      const { findings, finding, retests } = yield* setup;
      yield* findings.updateStatus({ projectId, id: finding.id, status: "confirmed" });
      const first = yield* retests.start({ projectId, findingId: finding.id, modelSelection });
      yield* drain(h.finish(first.threadId, "completed"));
      const result = yield* retests.recordVerdict({
        projectId,
        findingId: finding.id,
        retestId: first.retestId,
        verdict: "not-fixed",
      });
      expect(result).toMatchObject({
        findingStatus: "confirmed",
        retest: { status: "completed", verdict: "not-fixed" },
      });

      const failed = yield* retests.start({ projectId, findingId: finding.id, modelSelection });
      yield* drain(h.finish(failed.threadId, "failed"));
      const refused = yield* retests
        .recordVerdict({
          projectId,
          findingId: finding.id,
          retestId: failed.retestId,
          verdict: "fixed",
        })
        .pipe(Effect.flip);
      expect(refused.reason).toBe("conflict");
      expect((yield* findings.get({ projectId, id: finding.id })).status).toBe("confirmed");

      // A fixed verdict recorded after a completed run applies at once.
      const late = yield* retests.start({ projectId, findingId: finding.id, modelSelection });
      yield* drain(h.finish(late.threadId, "completed"));
      expect(
        (yield* retests.recordVerdict({
          projectId,
          findingId: finding.id,
          retestId: late.retestId,
          verdict: "fixed",
        })).findingStatus,
      ).toBe("fixed");
      expect(
        (yield* retests.list({ projectId, findingId: finding.id })).retests.map((retest) => [
          retest.status,
          retest.verdict,
        ]),
      ).toEqual([
        ["completed", "fixed"],
        ["failed", null],
        ["completed", "not-fixed"],
      ]);
      expect(
        (yield* retests
          .recordVerdict({
            projectId,
            findingId: finding.id,
            retestId: FindingRetestId.make("missing"),
            verdict: "fixed",
          })
          .pipe(Effect.flip)).reason,
      ).toBe("not-found");
    }).pipe(Effect.provide(h.layer));
  });

  it.effect("cancels a running retest and frees the finding after a failed launch", () => {
    const h = harness();
    return Effect.gen(function* () {
      const { finding, retests } = yield* setup;
      const started = yield* retests.start({ projectId, findingId: finding.id, modelSelection });
      const cancelled = yield* drain(
        retests.cancel({ projectId, findingId: finding.id, retestId: started.retestId }),
      );
      expect(cancelled).toMatchObject({ status: "cancelled", error: "cancelled by user" });
      expect(h.state.interrupts).toEqual([started.threadId]);

      h.state.failLaunch = true;
      const failed = yield* retests
        .start({ projectId, findingId: finding.id, modelSelection })
        .pipe(Effect.flip);
      expect(failed.reason).toBe("launch-failed");
      h.state.failLaunch = false;
      yield* retests.start({ projectId, findingId: finding.id, modelSelection });
      expect(
        (yield* retests.list({ projectId, findingId: finding.id })).retests.map(
          (retest) => retest.status,
        ),
      ).toEqual(["running", "failed", "cancelled"]);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect("deepens a finding into a derived intent and revives a finished assessment", () => {
    const h = harness();
    return Effect.gen(function* () {
      const { finding, retests, sql } = yield* setup;
      const assessments = yield* Assessments.AssessmentService;
      const assessment = yield* assessments.create({
        projectId,
        title: "Portal",
        goal: "Auth bypass",
      });
      const first = yield* retests.deepen({
        projectId,
        findingId: finding.id,
        assessmentId: assessment.id,
      });
      expect(first).toMatchObject({ assessmentId: assessment.id, priority: 8, revived: false });
      expect(first.summary).toContain('Deepen finding "Admin panel without auth" (high)');
      expect(h.state.wakes).toEqual([assessment.id]);

      const nodes = yield* sql<{ id: string; kind: string; state: string; payload_json: string }>`
        SELECT id, kind, state, payload_json FROM assessment_nodes
        WHERE assessment_id = ${assessment.id} AND kind IN ('finding', 'intent') ORDER BY kind`;
      expect(nodes.map((node) => [node.id, node.kind, node.state])).toEqual([
        [first.findingNodeId, "finding", "open"],
        [first.intentId, "intent", "open"],
      ]);
      expect(JSON.parse(nodes[0]!.payload_json)).toMatchObject({ findingId: finding.id });
      expect(
        yield* sql`SELECT src_id, rel, dst_id FROM assessment_edges
        WHERE assessment_id = ${assessment.id}`,
      ).toEqual([{ src_id: first.findingNodeId, rel: "derived_from", dst_id: first.intentId }]);
      expect(
        (yield* sql<{ node_id: string }>`SELECT node_id FROM assessment_anchors
          WHERE asset_id = ${assetId} ORDER BY node_id`)
          .map((row) => row.node_id)
          .toSorted(),
      ).toEqual([first.findingNodeId, first.intentId].toSorted());
      const activity = yield* (yield* AssessmentGraph.AssessmentGraphService).activity({
        assessmentId: assessment.id,
      });
      expect(activity.entries[0]).toMatchObject({
        type: "finding_deepened",
        detail: { findingId: finding.id, intentId: first.intentId },
      });

      yield* assessments.control({ id: assessment.id, action: "stop" });
      const second = yield* retests.deepen({
        projectId,
        findingId: finding.id,
        assessmentId: assessment.id,
        summary: "Try the same bypass on /api/admin.",
        priority: 10,
      });
      expect(second).toMatchObject({
        findingNodeId: first.findingNodeId,
        summary: "Try the same bypass on /api/admin.",
        priority: 10,
        revived: true,
      });
      expect(h.state.controls).toEqual([{ id: assessment.id, action: "resume" }]);
      expect((yield* assessments.get(assessment.id)).status).toBe("running");
    }).pipe(Effect.provide(h.layer));
  });
});
