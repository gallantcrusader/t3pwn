import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { AssessmentId } from "@t3tools/contracts/assessment";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ToolApprovalId, type ToolPolicyDecision } from "@t3tools/contracts/toolPolicy";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../persistence/Migrations.ts";
import { chainPreToolUseHooks, makeClaudeToolPolicyHook } from "./claudeToolPolicyHook.ts";
import { compileToolPattern } from "./toolPolicyPattern.ts";
import { ToolPolicyService, layerWith, toolPolicyDigest } from "./ToolPolicyService.ts";

const projectId = ProjectId.make("project-policy");
const otherProject = ProjectId.make("project-other");
const assessmentId = AssessmentId.make("assessment-policy");
const plannerThread = ThreadId.make("thread-planner");
const at = "2026-01-01T00:00:00.000Z";

const services = layerWith({ approvalTimeout: "1 minute" }).pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provide(NodeCrypto.layer),
);

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Policy', '/tmp/policy', '{}', ${at}, ${at})`;
  yield* sql`INSERT INTO assessments (id, project_id, title, planner_thread_id, created_at, updated_at)
    VALUES (${assessmentId}, ${projectId}, 'Policy', ${plannerThread}, ${at}, ${at})`;
});

const bash = (command: string) => ({ toolName: "Bash", toolInput: { command } });

const matches = (pattern: string, toolName: string, subject: string) => {
  const compiled = compileToolPattern(pattern);
  if ("error" in compiled) throw new Error(compiled.error);
  return compiled.matches(toolName, subject);
};

describe("compileToolPattern", () => {
  it("matches tool globs, substring input globs, and regexes", () => {
    expect(matches("Bash", "bash", "anything")).toBe(true);
    expect(matches("Bash|PowerShell", "PowerShell", "")).toBe(true);
    expect(matches("mcp__*", "mcp__t3__report_finding", "")).toBe(true);
    expect(matches("mcp__*", "Bash", "")).toBe(false);
    expect(matches("Bash(git push*--force)", "Bash", "cd x &&  git   push origin --force")).toBe(
      true,
    );
    expect(matches("Bash(git push*--force)", "Bash", "git push origin")).toBe(false);
    expect(matches("Bash(a.b)", "Bash", "axb")).toBe(false);
    expect(matches("Write(/etc/*)", "Write", "/etc/passwd")).toBe(true);
    expect(matches("Bash(re:^ls\\b)", "Bash", "ls -la")).toBe(true);
    expect(matches("Bash(re:^ls\\b)", "Bash", "echo; ls")).toBe(false);
  });

  it("explains invalid patterns", () => {
    expect(compileToolPattern("(x)")).toHaveProperty("error");
    expect(compileToolPattern("Bash(x")).toHaveProperty("error");
    expect(compileToolPattern("Bash(re:[)")).toHaveProperty("error");
    expect(compileToolPattern("Bash(  )")).toHaveProperty("error");
  });
});

describe("ToolPolicyService", () => {
  it.effect("seeds editable built-in rules for destructive commands", () =>
    Effect.gen(function* () {
      yield* seed;
      const policy = yield* ToolPolicyService;
      const { rules } = yield* policy.listRules({});
      expect(rules.length).toBe(8);
      expect(rules.every((rule) => rule.builtin && rule.projectId === null)).toBe(true);

      const cases: ReadonlyArray<readonly [string, string, string | null]> = [
        ["rm -rf /", "deny", "builtin-deny-rm-root"],
        ["sudo rm -rf --no-preserve-root /", "deny", "builtin-deny-rm-root"],
        ["rm -fr ~", "deny", "builtin-deny-rm-root"],
        ["rm -rf /*", "deny", "builtin-deny-rm-root"],
        ["rm -rf /tmp/build", "ask", "builtin-ask-rm-recursive"],
        ["rm -r ./dist && ls", "ask", "builtin-ask-rm-recursive"],
        ["rm file.txt", "allow", null],
        ["mkfs.ext4 /dev/sdb1", "deny", "builtin-deny-mkfs"],
        ["sudo reboot", "deny", "builtin-deny-power"],
        ["ls; shutdown -h now", "deny", "builtin-deny-power"],
        ["echo reboot", "allow", null],
        ["dd if=/dev/zero of=/dev/sda bs=1M", "deny", "builtin-deny-dd-device"],
        ["dd if=disk.img of=./copy.img", "allow", null],
        ["git push --force origin main", "ask", "builtin-ask-git-force-push"],
        ["git push -f", "ask", "builtin-ask-git-force-push"],
        ["git push origin main", "allow", null],
        ["git reset --hard HEAD~1", "ask", "builtin-ask-git-reset-hard"],
        ["chmod -R 777 .", "ask", "builtin-ask-chmod-recursive"],
        ["chmod 644 file", "allow", null],
      ];
      for (const [command, action, ruleId] of cases) {
        const decision = yield* policy.match(bash(command));
        expect({ command, action: decision.action, ruleId: decision.ruleId }).toEqual({
          command,
          action,
          ruleId,
        });
      }
      const write = yield* policy.match({ toolName: "Write", toolInput: { file_path: "/" } });
      expect(write.action).toBe("allow");

      const disabled = yield* policy.updateRule({
        id: rules[0]!.id,
        enabled: false,
      });
      expect(disabled.enabled).toBe(false);
      yield* policy.deleteRule({ id: rules[1]!.id });
      expect((yield* policy.listRules({})).rules.length).toBe(7);
    }).pipe(Effect.provide(services)),
  );

  it.effect("checks assessment, then project, then global rules, by priority then age", () =>
    Effect.gen(function* () {
      yield* seed;
      const policy = yield* ToolPolicyService;
      const global = yield* policy.createRule({
        toolPattern: "Bash(curl *)",
        action: "deny",
        priority: 50,
      });
      yield* TestClock.adjust("1 second");
      const globalLater = yield* policy.createRule({
        toolPattern: "Bash(curl*)",
        action: "allow",
        priority: 50,
      });
      const curl = bash("curl https://example.com");

      // Equal priority: the older rule wins.
      expect((yield* policy.match(curl)).ruleId).toBe(global.id);
      yield* policy.updateRule({ id: globalLater.id, priority: 60 });
      expect((yield* policy.match(curl)).ruleId).toBe(globalLater.id);

      const project = yield* policy.createRule({
        projectId,
        toolPattern: "Bash(curl*)",
        action: "deny",
        priority: -10,
      });
      expect((yield* policy.match({ ...curl, projectId })).ruleId).toBe(project.id);
      expect((yield* policy.match({ ...curl, projectId: otherProject })).ruleId).toBe(
        globalLater.id,
      );

      const assessment = yield* policy.createRule({
        assessmentId,
        toolPattern: "Bash",
        action: "ask",
      });
      // The thread's assessment and project are resolved from its planner thread.
      const viaThread = yield* policy.match({ ...curl, threadId: plannerThread });
      expect(viaThread).toMatchObject({ action: "ask", ruleId: assessment.id });
      const context = yield* policy.resolveContext({ threadId: plannerThread });
      expect(context).toEqual({ assessmentId, projectId, threadId: plannerThread });

      const projectRules = yield* policy.listRules({ projectId });
      expect(projectRules.rules.map((rule) => rule.id)).toEqual([project.id]);
      const invalid = yield* Effect.exit(
        policy.createRule({ toolPattern: "Bash(re:[)", action: "deny" }),
      );
      expect(invalid._tag).toBe("Failure");
    }).pipe(Effect.provide(services)),
  );

  it.effect("audits allowed and denied calls with digests and bounded input", () =>
    Effect.gen(function* () {
      yield* seed;
      const policy = yield* ToolPolicyService;
      const allowed = yield* policy.evaluate({ ...bash("ls"), threadId: plannerThread });
      expect(allowed).toMatchObject({ action: "allow", ruleId: null });
      yield* TestClock.adjust("1 second");
      const denied = yield* policy.evaluate(bash("rm -rf /"));
      expect(denied).toMatchObject({ action: "deny", ruleId: "builtin-deny-rm-root" });
      yield* TestClock.adjust("1 second");
      const huge = yield* policy.evaluate({
        toolName: "Write",
        toolInput: { file_path: "/tmp/x", content: "x".repeat(20_000) },
      });
      yield* policy.completeAudit({ id: huge.auditId!, status: "completed", output: { ok: 1 } });

      const { entries } = yield* policy.listAudit({});
      expect(entries.map((entry) => entry.id)).toEqual([
        huge.auditId,
        denied.auditId,
        allowed.auditId,
      ]);
      expect(entries[0]).toMatchObject({
        status: "completed",
        outputDigest: toolPolicyDigest({ ok: 1 }),
      });
      expect(entries[0]!.inputJson.length).toBeLessThan(9_000);
      expect(entries[1]).toMatchObject({
        action: "deny",
        effectiveAction: "deny",
        status: "denied",
        inputDigest: toolPolicyDigest({ command: "rm -rf /" }),
      });
      expect(entries[2]).toMatchObject({ assessmentId, threadId: plannerThread });
      const byAssessment = yield* policy.listAudit({ assessmentId });
      expect(byAssessment.entries.map((entry) => entry.id)).toEqual([allowed.auditId]);
    }).pipe(Effect.provide(services)),
  );

  it.effect("waits on an approval and resolves it once; a second decision conflicts", () =>
    Effect.gen(function* () {
      yield* seed;
      const policy = yield* ToolPolicyService;
      const approvals = yield* policy.subscribeApprovals;
      const call = yield* policy
        .evaluate({ ...bash("git push --force"), threadId: plannerThread })
        .pipe(Effect.forkChild);
      const pending = yield* PubSub.take(approvals);
      expect(pending).toMatchObject({
        status: "pending",
        assessmentId,
        threadId: plannerThread,
        ruleId: "builtin-ask-git-force-push",
      });
      const listed = yield* policy.listApprovals({ assessmentId, status: "pending" });
      expect(listed.approvals.map((approval) => approval.id)).toEqual([pending.id]);

      const decided = yield* policy.decideApproval(
        { id: pending.id, decision: "allow", note: "ok" },
        "tester",
      );
      expect(decided).toMatchObject({ changed: true, approval: { status: "allowed" } });
      const decision: ToolPolicyDecision = yield* Fiber.join(call);
      expect(decision).toMatchObject({ action: "allow", approvalId: pending.id, note: "ok" });

      const again = yield* policy.decideApproval({ id: pending.id, decision: "allow" });
      expect(again.changed).toBe(false);
      const flipped = yield* Effect.exit(
        policy.decideApproval({ id: pending.id, decision: "deny" }),
      );
      expect(Exit.isFailure(flipped)).toBe(true);
      const missing = yield* Effect.exit(
        policy.decideApproval({ id: ToolApprovalId.make("missing"), decision: "deny" }),
      );
      expect(Exit.isFailure(missing)).toBe(true);

      const { entries } = yield* policy.listAudit({});
      expect(entries[0]).toMatchObject({
        action: "ask",
        effectiveAction: "allow",
        status: "allowed",
        approvalId: pending.id,
      });
    }).pipe(Effect.provide(services)),
  );

  it.effect("denies an approval nobody answers in time", () =>
    Effect.gen(function* () {
      yield* seed;
      const policy = yield* ToolPolicyService;
      const approvals = yield* policy.subscribeApprovals;
      const call = yield* policy.evaluate(bash("git reset --hard")).pipe(Effect.forkChild);
      const pending = yield* PubSub.take(approvals);
      yield* TestClock.adjust("1 minute");
      const decision = yield* Fiber.join(call);
      expect(decision.action).toBe("deny");
      const timedOut = yield* PubSub.take(approvals);
      expect(timedOut).toMatchObject({ id: pending.id, status: "timeout", decidedBy: "timeout" });
      const late = yield* Effect.exit(policy.decideApproval({ id: pending.id, decision: "allow" }));
      expect(Exit.isFailure(late)).toBe(true);
      const { entries } = yield* policy.listAudit({});
      expect(entries[0]).toMatchObject({ effectiveAction: "deny", status: "timeout" });
    }).pipe(Effect.provide(services)),
  );

  it.effect("cancels the approval when the waiting call is interrupted", () =>
    Effect.gen(function* () {
      yield* seed;
      const policy = yield* ToolPolicyService;
      const approvals = yield* policy.subscribeApprovals;
      const call = yield* policy.evaluate(bash("chmod -R 700 .")).pipe(Effect.forkChild);
      const pending = yield* PubSub.take(approvals);
      yield* Fiber.interrupt(call);
      const { approvals: rows } = yield* policy.listApprovals({});
      expect(rows[0]).toMatchObject({ id: pending.id, status: "cancelled" });
      const { entries } = yield* policy.listAudit({});
      expect(entries[0]).toMatchObject({ effectiveAction: "deny", status: "cancelled" });
    }).pipe(Effect.provide(services)),
  );
});

describe("Claude tool policy hook", () => {
  const preToolUse = (tool_name: string, tool_input: unknown) =>
    ({
      hook_event_name: "PreToolUse",
      tool_name,
      tool_input,
      tool_use_id: "tool-1",
      session_id: "session",
      transcript_path: "/tmp/t",
      cwd: "/tmp",
    }) as unknown as Parameters<ReturnType<typeof makeClaudeToolPolicyHook>>[0];
  const options = { signal: new AbortController().signal };

  it("blocks a denied call, lets allowed and failed gates through, and skips other tools", async () => {
    const seen: Array<string> = [];
    const hook = makeClaudeToolPolicyHook(async (call) => {
      seen.push(call.toolName);
      const command = (call.toolInput as { command?: string }).command;
      if (command === "boom") throw new Error("db down");
      return command === "rm -rf /"
        ? { action: "deny", note: "Recursive delete." }
        : { action: "allow", note: "" };
    });
    const denied = await hook(preToolUse("Bash", { command: "rm -rf /" }), "tool-1", options);
    expect(denied).toMatchObject({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" },
    });
    expect(JSON.stringify(denied)).toContain("platform governance");
    expect(await hook(preToolUse("Bash", { command: "ls" }), "tool-1", options)).toEqual({});
    expect(await hook(preToolUse("Bash", { command: "boom" }), "tool-1", options)).toEqual({});
    expect(await hook(preToolUse("Read", { file_path: "/" }), "tool-1", options)).toEqual({});
    expect(seen).toEqual(["Bash", "Bash", "Bash"]);
  });

  it("runs the policy only after the scope hook lets the call through", async () => {
    let policyCalls = 0;
    const policy = makeClaudeToolPolicyHook(async () => {
      policyCalls += 1;
      return { action: "allow", note: "" };
    });
    const scopeDenies = chainPreToolUseHooks(
      async () => ({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: "out of scope",
        },
      }),
      policy,
    );
    expect(
      await scopeDenies(preToolUse("Bash", { command: "curl x" }), "tool-1", options),
    ).toMatchObject({ hookSpecificOutput: { permissionDecisionReason: "out of scope" } });
    expect(policyCalls).toBe(0);
    const scopeAllows = chainPreToolUseHooks(async () => ({}), policy);
    expect(await scopeAllows(preToolUse("Bash", { command: "ls" }), "tool-1", options)).toEqual({});
    expect(policyCalls).toBe(1);
  });
});
