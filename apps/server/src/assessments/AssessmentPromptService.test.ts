import { describe, expect, it } from "@effect/vitest";
import {
  AssessmentId,
  type Assessment,
  type AssessmentNodeSummary,
  type AssessmentOverview,
  type AssessmentTarget,
} from "@t3tools/contracts/assessment";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { TargetAssetId } from "@t3tools/contracts/targetAsset";
import {
  PLANNER_ROUND_COMPLETE,
  PROMPT_LIMITS,
  buildPlannerPrompt,
  buildWorkerPrompt,
} from "./AssessmentPromptService.ts";

const id = AssessmentId.make("assessment-prompt");
const at = "2026-01-01T00:00:00.000Z";

const assessment: Assessment = {
  id,
  projectId: ProjectId.make("project-prompt"),
  title: "Acme external",
  description: "",
  goal: "Find auth bypasses on the Acme portal.",
  status: "running",
  paused: false,
  coverageEnabled: true,
  trafficCaptureEnabled: false,
  plannerRound: 0,
  workerSlots: 3,
  createdAt: at,
  updatedAt: at,
};

const node = (
  nodeId: string,
  kind: AssessmentNodeSummary["kind"],
  summary: string,
  extra: Partial<AssessmentNodeSummary> = {},
): AssessmentNodeSummary => ({
  id: nodeId,
  kind,
  state: kind === "intent" ? "open" : "active",
  summary,
  priority: 5,
  assetIds: [],
  ...extra,
});

const target: AssessmentTarget = {
  id: "target-1",
  assessmentId: id,
  kind: "root_domain",
  value: "acme.example",
  assetId: null,
  source: "manual",
  reason: "",
  createdAt: at,
};

const overview = (patch: Partial<AssessmentOverview> = {}): AssessmentOverview => ({
  assessment,
  goals: [node("goal-1", "goal", "Prove an auth bypass")],
  hints: [],
  openIntents: [],
  runningIntents: [],
  recentDoneIntents: [],
  recentFacts: [],
  findings: [],
  counts: { facts: 0, findings: 0, doneIntents: 0, openIntents: 0 },
  ...patch,
});

describe("buildPlannerPrompt", () => {
  it("asks the first round to decompose the goal and later rounds to review changes", () => {
    const first = buildPlannerPrompt({ overview: overview(), targets: [target], round: 1 });
    expect(first).toContain("round 1");
    expect(first).toContain("This is the first round");
    expect(first).toContain(`id ${id}`);
    expect(first).toContain(assessment.goal);
    expect(first).toContain("- root_domain: acme.example");
    expect(first).toContain("assessment_intent_add");
    expect(first.trimEnd().endsWith(`${PLANNER_ROUND_COMPLETE}.`)).toBe(true);

    const later = buildPlannerPrompt({
      overview: overview({
        hints: [node("hint-1", "hint", "Login form reflects the username")],
        recentDoneIntents: [node("done-1", "intent", "Map login endpoints", { state: "done" })],
        recentFacts: [
          node("fact-1", "fact", "/login sets a JWT", {
            assetIds: [TargetAssetId.make("asset-1")],
          }),
        ],
        counts: { facts: 1, findings: 0, doneIntents: 1, openIntents: 0 },
      }),
      targets: [target],
      todos: [{ position: 0, text: "Test JWT alg confusion", status: "pending" }],
      constraints: [
        { id: "c1", assessmentId: id, type: "deny", text: "No brute force", createdAt: at },
      ],
      round: 3,
    });
    expect(later).toContain("round 3");
    expect(later).not.toContain("This is the first round");
    expect(later).toContain("follow-up round");
    expect(later).toContain("- [hint-1] (p5) Login form reflects the username");
    expect(later).toContain("- [done-1] (p5 · done) Map login endpoints");
    expect(later).toContain("/login sets a JWT · assets: asset-1");
    expect(later).toContain("- [pending] Test JWT alg confusion");
    expect(later).toContain("- DENY: No brute force");
  });

  it("bounds long lists and says how many were left out", () => {
    const open = Array.from({ length: 45 }, (_, index) =>
      node(`intent-${index}`, "intent", `check ${index} ${"x".repeat(1_000)}`),
    );
    const prompt = buildPlannerPrompt({
      overview: overview({ openIntents: open, counts: { ...overview().counts, openIntents: 80 } }),
      targets: [],
      round: 2,
    });
    expect(prompt).toContain(`## Open intents (${PROMPT_LIMITS.openIntents} of 80)`);
    expect(prompt).toContain("[intent-29]");
    expect(prompt).not.toContain("[intent-30]");
    expect(prompt).not.toContain("x".repeat(PROMPT_LIMITS.summaryChars));
  });

  it("renders server-owned todos with statuses and keeps the planner off execution", () => {
    const prompt = buildPlannerPrompt({
      overview: overview(),
      targets: [target],
      todos: [
        { position: 0, text: "Map the API", status: "completed" },
        { position: 1, text: "Fuzz /upload", status: "in_progress" },
        { position: 2, text: "Check SSO", status: "pending" },
      ],
      constraints: [
        { id: "c1", assessmentId: id, type: "allow", text: "Staging only", createdAt: at },
        { id: "c2", assessmentId: id, type: "deny", text: "No DoS", createdAt: at },
      ],
      round: 2,
    });
    expect(prompt).toContain(
      "## Planner todos\n- [completed] Map the API\n- [in_progress] Fuzz /upload\n- [pending] Check SSO",
    );
    expect(prompt).toContain("## Operator constraints\n- ALLOW: Staging only\n- DENY: No DoS");
    expect(prompt).toContain("You own the planner todo list");
    expect(prompt).toContain("Never execute an intent yourself");
    for (const tool of ["assessment_goal_met", "assessment_kill_work", "assessment_worker_trace"])
      expect(prompt).toContain(tool);
  });

  it("says plainly when there are no hints, targets or todos", () => {
    const prompt = buildPlannerPrompt({ overview: overview(), targets: [], round: 1 });
    expect(prompt).toContain("## Planner todos\nNone.");
    expect(prompt).toContain("## Hints\nNone.");
    expect(prompt).toContain("## Targets\nNo targets declared yet.");
    expect(prompt).toContain("## Operator constraints\nNone beyond the engagement scope.");
  });
});

describe("buildWorkerPrompt", () => {
  const intent = node("intent-7", "intent", "Test /api/users for IDOR", {
    priority: 8,
    assetIds: [TargetAssetId.make("asset-api")],
  });

  it("gives the worker its intent, scope, tool flow and a required finish", () => {
    const prompt = buildWorkerPrompt({
      assessment,
      intent,
      targets: [target],
      hints: [node("hint-1", "hint", "Users ids are sequential")],
      constraints: [
        { id: "c1", assessmentId: id, type: "deny", text: "No account deletion", createdAt: at },
      ],
    });
    expect(prompt).toContain(assessment.goal);
    expect(prompt).toContain("- id: intent-7");
    expect(prompt).toContain("- summary: Test /api/users for IDOR");
    expect(prompt).toContain("- asset-api");
    expect(prompt).toContain("- root_domain: acme.example");
    expect(prompt).toContain("Users ids are sequential");
    expect(prompt).toContain("- DENY: No account deletion");
    expect(prompt).toContain("engagement scope");
    for (const tool of [
      "assessment_fact_record",
      "report_finding",
      "target_asset_record",
      "assessment_intent_control",
    ])
      expect(prompt).toContain(tool);
    expect(prompt).toContain(`assessmentId "${id}", intentId "intent-7"`);
    expect(prompt).toContain('action "complete"');
    expect(prompt).toContain('action "block"');
  });

  it("holds the worker to its one intent and shows the planner's todos as context", () => {
    const prompt = buildWorkerPrompt({
      assessment,
      intent,
      targets: [target],
      hints: [],
      todos: [{ position: 0, text: "Fuzz /upload", status: "in_progress" }],
    });
    expect(prompt).toContain(
      "## Planner todos (context only; the planner owns them)\n- [in_progress] Fuzz /upload",
    );
    expect(prompt).toContain("Work on this one intent only.");
    expect(prompt).toContain("including negative results");
    expect(prompt).toContain("Do not add intents, goals or todos");
    expect(prompt).toContain(`assessment_worker_trace (assessmentId "${id}", intentId "intent-7")`);
    expect(prompt).not.toContain("assessment_intent_add");
  });

  it("handles an intent with no assets, hints or targets", () => {
    const prompt = buildWorkerPrompt({
      assessment,
      intent: { ...intent, assetIds: [] },
      targets: [],
      hints: [],
    });
    expect(prompt).toContain("## Intent assets\nNone anchored.");
    expect(prompt).toContain("## Hints\nNone.");
    expect(prompt).toContain("## Targets\nNo targets declared yet.");
    expect(prompt).toContain("## Operator constraints\nNone beyond the engagement scope.");
    expect(prompt).not.toContain("Planner todos");
  });
});
