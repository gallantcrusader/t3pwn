import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { AssessmentId, type AssessmentIntentAction } from "@t3tools/contracts/assessment";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { TargetAssetId } from "@t3tools/contracts/targetAsset";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import { AssessmentGraphService, layer as graphLayer } from "./AssessmentGraphService.ts";
import { AssessmentService, layer as assessmentLayer } from "./AssessmentService.ts";

const projectId = ProjectId.make("project-graph");
const assessmentA = AssessmentId.make("assessment-a");
const assessmentB = AssessmentId.make("assessment-b");
const assetId = TargetAssetId.make("asset-1");
const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

const services = Layer.merge(graphLayer, assessmentLayer).pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provide(NodeCrypto.layer),
);

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Graph', '/tmp/graph', '{}', ${at(0)}, ${at(0)})`;
  for (const id of [assessmentA, assessmentB]) {
    yield* sql`INSERT INTO assessments (id, project_id, title, created_at, updated_at)
      VALUES (${id}, ${projectId}, ${id}, ${at(0)}, ${at(0)})`;
  }
  yield* sql`INSERT INTO target_assets (id, type, domain, created_at, last_seen, updated_at)
    VALUES (${assetId}, 'root_domain', 'example.com', ${at(0)}, ${at(0)}, ${at(0)})`;
});

const insertNode = (input: {
  id: string;
  assessmentId?: AssessmentId;
  kind?: string;
  state?: string;
  priority?: number;
  minute?: number;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const created = at(input.minute ?? 1);
    yield* sql`INSERT INTO assessment_nodes
      (id, assessment_id, kind, state, payload_json, priority, created_at, updated_at)
      VALUES (${input.id}, ${input.assessmentId ?? assessmentA}, ${input.kind ?? "intent"},
        ${input.state ?? "open"}, ${JSON.stringify({ summary: `node ${input.id}` })},
        ${input.priority ?? 5}, ${created}, ${created})`;
  });

describe("AssessmentGraphService", () => {
  it.effect("bounds the graph to the assessment's top nodes and their edges and anchors", () =>
    Effect.gen(function* () {
      yield* seed;
      const sql = yield* SqlClient.SqlClient;
      yield* insertNode({ id: "n1", kind: "goal", state: "active", priority: 9 });
      yield* insertNode({ id: "n2", priority: 5, minute: 3 });
      yield* insertNode({ id: "n3", priority: 5, minute: 2 });
      yield* insertNode({ id: "n4", kind: "fact", state: "confirmed", priority: 1 });
      yield* insertNode({ id: "other", assessmentId: assessmentB, priority: 10 });
      for (const [src, dst] of [
        ["n1", "n2"],
        ["n1", "n3"],
        ["n2", "n4"],
      ] as const) {
        yield* sql`INSERT INTO assessment_edges (assessment_id, src_id, rel, dst_id)
          VALUES (${assessmentA}, ${src}, 'spawns', ${dst})`;
      }
      yield* sql`INSERT INTO assessment_anchors (node_id, asset_id) VALUES ('n1', ${assetId}), ('n4', ${assetId})`;

      const graphs = yield* AssessmentGraphService;
      const graph = yield* graphs.graph({ assessmentId: assessmentA, nodeLimit: 3 });
      expect(graph.nodes.map((node) => node.id)).toEqual(["n1", "n2", "n3"]);
      expect(graph.nodes[1]?.summary).toBe("node n2");
      expect(graph.edges).toEqual([
        { srcId: "n1", rel: "spawns", dstId: "n2" },
        { srcId: "n1", rel: "spawns", dstId: "n3" },
      ]);
      expect(graph.anchors).toEqual([{ nodeId: "n1", assetId }]);
      expect(graph.counts).toEqual({ nodes: 4, edges: 3, anchors: 2 });

      const edgeBounded = yield* graphs.graph({ assessmentId: assessmentA, edgeLimit: 1 });
      expect(edgeBounded.nodes).toHaveLength(4);
      expect(edgeBounded.edges).toHaveLength(1);
    }).pipe(Effect.provide(services)),
  );

  it.effect("pages activity newest first with parsed detail", () =>
    Effect.gen(function* () {
      yield* seed;
      const graphs = yield* AssessmentGraphService;
      for (const step of [1, 2, 3]) {
        yield* graphs.recordActivity({
          assessmentId: assessmentA,
          type: "round",
          worker: "planner",
          detail: { step },
        });
      }
      yield* graphs.recordActivity({ assessmentId: assessmentB, type: "round" });

      const first = yield* graphs.activity({ assessmentId: assessmentA, limit: 2 });
      expect(first.entries.map((entry) => entry.detail)).toEqual([{ step: 3 }, { step: 2 }]);
      expect(first.entries[0]?.worker).toBe("planner");
      expect(first.nextCursor).toBe(first.entries[1]?.id);

      const second = yield* graphs.activity({
        assessmentId: assessmentA,
        limit: 2,
        cursor: first.nextCursor ?? undefined,
      });
      expect(second.entries.map((entry) => entry.detail)).toEqual([{ step: 1 }]);
      expect(second.nextCursor).toBeNull();
    }).pipe(Effect.provide(services)),
  );

  it.effect("adds anchored hints with activity and surfaces them in the overview", () =>
    Effect.gen(function* () {
      yield* seed;
      const sql = yield* SqlClient.SqlClient;
      const graphs = yield* AssessmentGraphService;
      const [hint] = yield* graphs.addHints({
        assessmentId: assessmentA,
        hints: [{ text: "Try the admin login", assetIds: [assetId] }],
      });
      expect(hint).toMatchObject({ kind: "hint", state: "active", assetIds: [assetId] });

      const anchors = yield* sql<{ readonly asset_id: string }>`SELECT asset_id
        FROM assessment_anchors WHERE node_id = ${hint!.id}`;
      expect(anchors).toEqual([{ asset_id: assetId }]);
      const { entries } = yield* graphs.activity({ assessmentId: assessmentA });
      expect(entries[0]).toMatchObject({ type: "hint", nodeId: hint!.id });

      yield* insertNode({ id: "done-intent", state: "done" });
      const overview = yield* (yield* AssessmentService).overview(assessmentA);
      expect(overview.hints.map((node) => node.summary)).toEqual(["Try the admin login"]);
      expect(overview.recentDoneIntents.map((node) => node.id)).toEqual(["done-intent"]);
      expect(overview.counts.doneIntents).toBe(1);
    }).pipe(Effect.provide(services)),
  );

  it.effect("applies exactly the allowed intent transitions", () =>
    Effect.gen(function* () {
      yield* seed;
      for (const id of ["i1", "i2", "i3", "i4", "i5"]) yield* insertNode({ id });
      const graphs = yield* AssessmentGraphService;
      const control = (intentId: string, action: AssessmentIntentAction) =>
        graphs.controlIntent({ assessmentId: assessmentA, intentId, action });
      const conflict = (intentId: string, action: AssessmentIntentAction) =>
        control(intentId, action).pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        );

      expect(yield* conflict("i1", "complete")).toBe("conflict");
      expect(yield* conflict("i1", "block")).toBe("conflict");
      const claimed = yield* graphs.controlIntent({
        assessmentId: assessmentA,
        intentId: "i1",
        action: "claim",
        threadId: "thread-1",
        runId: "run-1",
      });
      expect(claimed.intent).toMatchObject({ id: "i1", state: "running", summary: "node i1" });
      expect(yield* conflict("i1", "claim")).toBe("conflict");
      const completed = yield* graphs.controlIntent({
        assessmentId: assessmentA,
        intentId: "i1",
        action: "complete",
        summary: "found login",
      });
      expect(completed.intent.state).toBe("done");
      expect(yield* conflict("i1", "cancel")).toBe("conflict");

      yield* control("i2", "claim");
      const blocked = yield* graphs.controlIntent({
        assessmentId: assessmentA,
        intentId: "i2",
        action: "block",
        reason: "rate limited",
      });
      expect(blocked.intent.state).toBe("blocked");
      expect(yield* conflict("i2", "cancel")).toBe("conflict");

      expect((yield* control("i3", "cancel")).intent.state).toBe("cancelled");
      yield* control("i4", "claim");
      expect((yield* control("i4", "cancel")).intent.state).toBe("cancelled");
      expect(yield* conflict("i5", "reset")).toBe("conflict");
      yield* graphs.controlIntent({
        assessmentId: assessmentA,
        intentId: "i5",
        action: "claim",
        threadId: "thread-5",
      });
      expect((yield* control("i5", "reset")).intent.state).toBe("open");

      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ readonly thread_id: string; readonly run_id: string }>`
        SELECT thread_id, run_id FROM assessment_nodes WHERE id = 'i1'`;
      expect(row).toEqual({ thread_id: "thread-1", run_id: "run-1" });
      const [reset] = yield* sql<{ readonly thread_id: string | null }>`
        SELECT thread_id FROM assessment_nodes WHERE id = 'i5'`;
      expect(reset).toEqual({ thread_id: null });
      const { entries } = yield* graphs.activity({ assessmentId: assessmentA, limit: 100 });
      const blockEntry = entries.find((entry) => entry.id === blocked.activityId);
      expect(blockEntry).toMatchObject({ type: "intent", intentId: "i2" });
      expect(blockEntry?.detail).toEqual({
        action: "block",
        from: "running",
        to: "blocked",
        reason: "rate limited",
      });
      const claimEntry = entries.find((entry) => entry.id === claimed.activityId);
      expect(claimEntry).toMatchObject({ threadId: "thread-1", runId: "run-1" });
    }).pipe(Effect.provide(services)),
  );

  it.effect("lets only one concurrent claimer win an intent", () =>
    Effect.gen(function* () {
      yield* seed;
      yield* insertNode({ id: "contested" });
      const graphs = yield* AssessmentGraphService;
      const results = yield* Effect.all(
        Array.from({ length: 4 }, () =>
          graphs
            .controlIntent({ assessmentId: assessmentA, intentId: "contested", action: "claim" })
            .pipe(Effect.result),
        ),
        { concurrency: "unbounded" },
      );
      expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
    }).pipe(Effect.provide(services)),
  );

  it.effect("replaces todos atomically and lists constraints", () =>
    Effect.gen(function* () {
      yield* seed;
      const sql = yield* SqlClient.SqlClient;
      const graphs = yield* AssessmentGraphService;
      yield* graphs.updateTodos({
        assessmentId: assessmentA,
        todos: [
          { text: "Map auth", status: "completed" },
          { text: "Fuzz search", status: "in_progress" },
          { text: "Check uploads", status: "pending" },
        ],
      });
      const replaced = yield* graphs.updateTodos({
        assessmentId: assessmentA,
        todos: [{ text: "Check uploads", status: "in_progress" }],
      });
      expect(replaced).toEqual([{ position: 0, text: "Check uploads", status: "in_progress" }]);
      expect(yield* graphs.todos(assessmentA)).toEqual(replaced);

      yield* sql`INSERT INTO assessment_constraints (id, assessment_id, type, text, created_at)
        VALUES ('c2', ${assessmentA}, 'deny', 'No DoS', ${at(2)}),
          ('c1', ${assessmentA}, 'allow', 'Staging only', ${at(1)}),
          ('c3', ${assessmentB}, 'deny', 'Other', ${at(1)})`;
      const constraints = yield* graphs.listConstraints(assessmentA);
      expect(constraints.map((constraint) => [constraint.id, constraint.type])).toEqual([
        ["c1", "allow"],
        ["c2", "deny"],
      ]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("rejects missing assessments and intents outside the assessment", () =>
    Effect.gen(function* () {
      yield* seed;
      yield* insertNode({ id: "foreign", assessmentId: assessmentB });
      yield* insertNode({ id: "a-fact", kind: "fact", state: "confirmed" });
      const graphs = yield* AssessmentGraphService;
      const reason = <A>(effect: Effect.Effect<A, { readonly reason: string }>) =>
        effect.pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        );
      const missing = AssessmentId.make("missing");
      expect(yield* reason(graphs.graph({ assessmentId: missing }))).toBe("not-found");
      expect(yield* reason(graphs.activity({ assessmentId: missing }))).toBe("not-found");
      expect(yield* reason(graphs.todos(missing))).toBe("not-found");
      expect(
        yield* reason(graphs.addHints({ assessmentId: missing, hints: [{ text: "x" }] })),
      ).toBe("not-found");
      expect(
        yield* reason(
          graphs.controlIntent({ assessmentId: assessmentA, intentId: "nope", action: "claim" }),
        ),
      ).toBe("not-found");
      expect(
        yield* reason(
          graphs.controlIntent({ assessmentId: assessmentA, intentId: "foreign", action: "claim" }),
        ),
      ).toBe("invalid");
      expect(
        yield* reason(
          graphs.controlIntent({ assessmentId: assessmentA, intentId: "a-fact", action: "claim" }),
        ),
      ).toBe("invalid");
    }).pipe(Effect.provide(services)),
  );
  it.effect("lists only the requested project's assessments and counts them", () =>
    Effect.gen(function* () {
      yield* seed;
      const assessments = yield* AssessmentService;
      const listed = yield* assessments.list({ projectId });
      expect(listed.total).toBe(2);
      expect(listed.assessments.map((entry) => entry.id)).toEqual(["assessment-a", "assessment-b"]);
    }).pipe(Effect.provide(services)),
  );
});
