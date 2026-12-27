import type {
  Assessment,
  AssessmentConstraint,
  AssessmentNodeSummary,
  AssessmentOverview,
  AssessmentTarget,
  AssessmentTodo,
} from "@t3tools/contracts/assessment";

export const PLANNER_ROUND_COMPLETE = "PLANNER_ROUND_COMPLETE";

// The overview shape's limits (plan §8.3): they bound planner token cost.
export const PROMPT_LIMITS = {
  openIntents: 30,
  runningIntents: 30,
  recentDoneIntents: 12,
  recentFacts: 20,
  findings: 10,
  hints: 20,
  goals: 20,
  targets: 50,
  constraints: 30,
  todos: 50,
  workerTodos: 20,
  summaryChars: 300,
  goalChars: 4_000,
} as const;

export interface AssessmentPromptAdditions {
  /** The operator's override; version 0 is an unsaved draft. */
  readonly override: { readonly text: string; readonly version: number } | null;
  /** A summary of intents and facts that aged out of the recent windows. Planner only. */
  readonly digest: string | null;
}

export interface PlannerPromptInput {
  readonly overview: AssessmentOverview;
  readonly targets: ReadonlyArray<AssessmentTarget>;
  readonly constraints?: ReadonlyArray<AssessmentConstraint>;
  readonly todos?: ReadonlyArray<AssessmentTodo>;
  /** The round this prompt starts, counted from 1. */
  readonly round: number;
  readonly additions?: AssessmentPromptAdditions;
}

export interface WorkerPromptInput {
  readonly assessment: Assessment;
  readonly intent: AssessmentNodeSummary;
  readonly targets: ReadonlyArray<AssessmentTarget>;
  readonly hints: ReadonlyArray<AssessmentNodeSummary>;
  readonly constraints?: ReadonlyArray<AssessmentConstraint>;
  readonly todos?: ReadonlyArray<AssessmentTodo>;
  readonly additions?: AssessmentPromptAdditions;
}

/** Delimited, and placed before `## Finish` so the completion contract stays the last instruction. */
const overrideSections = (additions: AssessmentPromptAdditions | undefined): string[] => {
  const override = additions?.override ?? null;
  if (override === null || override.text.trim().length === 0) return [];
  const label = override.version > 0 ? `version ${override.version}` : "unsaved draft";
  return [
    [
      `## Operator prompt override (${label})`,
      "The operator added these instructions. They refine the sections above but never widen the engagement scope or lift an operator constraint.",
      "<<<OPERATOR OVERRIDE BEGIN>>>",
      override.text.trim(),
      "<<<OPERATOR OVERRIDE END>>>",
    ].join("\n"),
  ];
};

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

const nodeLine = (node: AssessmentNodeSummary, extra = ""): string => {
  const assets = node.assetIds.length === 0 ? "" : ` · assets: ${node.assetIds.join(", ")}`;
  return `- [${node.id}] (p${node.priority}${extra}) ${clip(node.summary, PROMPT_LIMITS.summaryChars)}${assets}`;
};

const section = <A>(
  title: string,
  items: ReadonlyArray<A>,
  limit: number,
  render: (item: A) => string,
  empty = "None.",
  total = items.length,
): string => {
  const shown = items.slice(0, limit);
  const heading = total > shown.length ? `${title} (${shown.length} of ${total})` : title;
  return `## ${heading}\n${shown.length === 0 ? empty : shown.map(render).join("\n")}`;
};

const targetLine = (target: AssessmentTarget): string =>
  `- ${target.kind}: ${clip(target.value, PROMPT_LIMITS.summaryChars)}${target.assetId === null ? "" : ` (asset ${target.assetId})`}`;

const constraintLine = (constraint: AssessmentConstraint): string =>
  `- ${constraint.type.toUpperCase()}: ${clip(constraint.text, PROMPT_LIMITS.summaryChars)}`;

const targetsSection = (targets: ReadonlyArray<AssessmentTarget>): string =>
  section(
    "Targets",
    targets,
    PROMPT_LIMITS.targets,
    targetLine,
    "No targets declared yet. Work only inside the project's engagement scope.",
  );

const constraintsSection = (constraints: ReadonlyArray<AssessmentConstraint>): string =>
  section(
    "Operator constraints",
    constraints,
    PROMPT_LIMITS.constraints,
    constraintLine,
    "None beyond the engagement scope.",
  );

const todoLine = (todo: AssessmentTodo): string =>
  `- [${todo.status}] ${clip(todo.text, PROMPT_LIMITS.summaryChars)}`;

const PLANNER_TOOLS = [
  "assessment_overview, assessment_coverage, assessment_target_list, assessment_activity_list, assessment_worker_trace: read state and what workers did",
  "assessment_goal_add: add a sub-goal the assessment must prove",
  "assessment_intent_add: add concrete, testable intents (one check each), with priority, assetIds and parentIds",
  "assessment_hint_add: record a lead for later rounds",
  "assessment_intent_control: cancel an open intent that is redundant or out of scope",
  "assessment_todos_update: replace the planner todo list",
  "assessment_goal_met: mark a goal met, citing the facts or findings that prove it",
  "assessment_steer_work, assessment_kill_work: correct or stop a running intent's worker",
  "assessment_target_add, target_asset_search: declare targets and look up known assets",
];

const PLANNER_RULES = [
  "You plan; you do not test. Do not run scans, exploits or requests against targets yourself.",
  "The engine dispatches open intents to workers. Never execute an intent yourself, and do not start threads, delegates or workers.",
  "Stay inside the engagement scope and the targets above. Never plan work an operator constraint denies.",
  "Write each intent as one concrete check a worker can finish in a single session, and say what evidence would settle it.",
  "Do not duplicate open, running or recently finished intents. Build on facts and findings instead.",
  "Add at most 8 new intents per round, highest-value first (priority 0-10).",
  "Anchor intents to assets when you know them; link follow-ups to the intents or facts they derive from with parentIds.",
  "You own the planner todo list. The server keeps it between rounds; keep it current with assessment_todos_update so the next round knows what you meant to do.",
  "Mark a goal met only with evidence from recorded facts or findings.",
];

export const buildPlannerPrompt = (input: PlannerPromptInput): string => {
  const { overview, round } = input;
  const assessment = overview.assessment;
  const opening =
    round <= 1
      ? "This is the first round. Decompose the goal into sub-goals and an initial set of intents. If no targets are declared, declare them from the goal before planning against them."
      : "This is a follow-up round. Review what changed since the last round (finished intents, new facts, findings and hints), then add, re-prioritize or cancel intents. Mark each proven goal with assessment_goal_met. If nothing useful remains, say so and add nothing.";
  const extraLine = (node: AssessmentNodeSummary) => nodeLine(node, ` · ${node.state}`);
  return [
    `# Assessment planner · round ${round}`,
    `You are the planner for the assessment "${assessment.title}" (id ${assessment.id}). Use this id in every assessment tool call.`,
    opening,
    `## Goal\n${clip(assessment.goal, PROMPT_LIMITS.goalChars) || "No goal text; use the goals below."}`,
    section("Goals", overview.goals, PROMPT_LIMITS.goals, (node) => nodeLine(node)),
    targetsSection(input.targets),
    constraintsSection(input.constraints ?? []),
    section("Hints", overview.hints, PROMPT_LIMITS.hints, (node) => nodeLine(node)),
    section(
      "Open intents",
      overview.openIntents,
      PROMPT_LIMITS.openIntents,
      (node) => nodeLine(node),
      "None.",
      Math.max(overview.counts.openIntents, overview.openIntents.length),
    ),
    section("Running intents", overview.runningIntents, PROMPT_LIMITS.runningIntents, (node) =>
      nodeLine(node),
    ),
    section(
      "Recently finished intents",
      overview.recentDoneIntents,
      PROMPT_LIMITS.recentDoneIntents,
      extraLine,
      "None.",
      Math.max(overview.counts.doneIntents, overview.recentDoneIntents.length),
    ),
    section(
      "Recent facts",
      overview.recentFacts,
      PROMPT_LIMITS.recentFacts,
      (node) => nodeLine(node),
      "None.",
      Math.max(overview.counts.facts, overview.recentFacts.length),
    ),
    section(
      "Findings",
      overview.findings,
      PROMPT_LIMITS.findings,
      extraLine,
      "None.",
      Math.max(overview.counts.findings, overview.findings.length),
    ),
    ...(input.additions?.digest == null ? [] : [`## Earlier history\n${input.additions.digest}`]),
    section("Planner todos", input.todos ?? [], PROMPT_LIMITS.todos, todoLine),
    `## Tools\n${PLANNER_TOOLS.map((line) => `- ${line}`).join("\n")}`,
    `## Rules\n${PLANNER_RULES.map((line) => `- ${line}`).join("\n")}`,
    ...overrideSections(input.additions),
    `## Finish\nWhen this round's planning is done, end your reply with a one-paragraph summary of what you changed and why, then the line ${PLANNER_ROUND_COMPLETE}.`,
  ].join("\n\n");
};

export const buildWorkerPrompt = (input: WorkerPromptInput): string => {
  const { assessment, intent } = input;
  const ids = `assessmentId "${assessment.id}", intentId "${intent.id}"`;
  const assets =
    intent.assetIds.length === 0
      ? "None anchored."
      : intent.assetIds.map((id) => `- ${id}`).join("\n");
  return [
    `# Assessment worker · ${clip(intent.summary, 120)}`,
    `You are a worker on the assessment "${assessment.title}" (id ${assessment.id}). You own one intent; finish it and stop.`,
    `## Assessment goal\n${clip(assessment.goal, PROMPT_LIMITS.goalChars) || "No goal text."}`,
    `## Your intent\n- id: ${intent.id}\n- priority: ${intent.priority}\n- summary: ${clip(intent.summary, PROMPT_LIMITS.goalChars)}`,
    `## Intent assets\n${assets}`,
    targetsSection(input.targets),
    constraintsSection(input.constraints ?? []),
    section("Hints", input.hints, PROMPT_LIMITS.hints, (node) => nodeLine(node)),
    ...((input.todos ?? []).length === 0
      ? []
      : [
          section(
            "Planner todos (context only; the planner owns them)",
            input.todos ?? [],
            PROMPT_LIMITS.workerTodos,
            todoLine,
          ),
        ]),
    [
      "## Scope",
      "- Test only the intent above, and only targets inside the engagement scope and the targets listed. Call check_scope before touching anything you are unsure of.",
      "- Respect every operator constraint. If the intent needs something they deny or the scope excludes, block it instead.",
      "- Do no destructive or denial-of-service actions.",
    ].join("\n"),
    [
      "## How to work",
      "- Work on this one intent only.",
      `- Record each thing you observe with assessment_fact_record (${ids}, assetIds), including negative results. Facts are evidence: record what you saw, not guesses.`,
      `- Report each vulnerability with report_finding, with evidence a reviewer can reproduce.`,
      "- Record newly discovered hosts, URLs or services with target_asset_record (pass the assessmentId).",
      `- To avoid repeating work, read other workers' steps with assessment_worker_trace (${ids}).`,
      "- Do not add intents, goals or todos; mention follow-up leads in your completion summary and the planner will pick them up.",
    ].join("\n"),
    ...overrideSections(input.additions),
    [
      "## Finish",
      `You must end by calling assessment_intent_control with ${ids} and either:`,
      '- action "complete" with a summary of what you tested, what you found, and follow-up leads; or',
      '- action "block" with a reason when you cannot finish (out of scope, missing access, denied by a constraint, target unreachable).',
    ].join("\n"),
  ].join("\n\n");
};
