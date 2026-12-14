import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Built-in rules, seeded once and then editable or deletable like any other rule. Pattern syntax
 * is documented in `policy/toolPolicyPattern.ts`. Denies outrank asks so `rm -rf /` is never
 * downgraded to an approval by the broader `rm -r` ask.
 */
const SHELL = "Bash|PowerShell";
// A command boundary: start of input, a separator, or `sudo`.
const AT_COMMAND = String.raw`(^|[;&|(]\s*|\bsudo\s+)`;
const BUILTIN_RULES: ReadonlyArray<
  readonly [id: string, priority: number, pattern: string, action: string, note: string]
> = [
  [
    "builtin-deny-rm-root",
    1000,
    String.raw`${SHELL}(re:\brm\s+(-\S+\s+)*(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\s+(-\S+\s+)*(/|~|\$HOME)/?\*?(\s|[;&|)]|$))`,
    "deny",
    "Recursive delete of the filesystem root or home directory.",
  ],
  [
    "builtin-deny-mkfs",
    1000,
    String.raw`${SHELL}(re:${AT_COMMAND}mkfs(\.\w+)?\b)`,
    "deny",
    "Formats a filesystem.",
  ],
  [
    "builtin-deny-power",
    1000,
    String.raw`${SHELL}(re:${AT_COMMAND}(shutdown|reboot|poweroff|halt|systemctl\s+(reboot|poweroff|halt))\b)`,
    "deny",
    "Shuts down or reboots the host.",
  ],
  [
    "builtin-deny-dd-device",
    1000,
    String.raw`${SHELL}(re:\bdd\b[^;&|]*\bof=/dev/)`,
    "deny",
    "Writes raw data to a block device.",
  ],
  [
    "builtin-ask-git-force-push",
    500,
    String.raw`${SHELL}(re:\bgit\b[^;&|]*\bpush\b[^;&|]*(--force|\s-f\b))`,
    "ask",
    "Force push rewrites remote history.",
  ],
  [
    "builtin-ask-git-reset-hard",
    500,
    String.raw`${SHELL}(re:\bgit\b[^;&|]*\breset\b[^;&|]*--hard\b)`,
    "ask",
    "Hard reset discards uncommitted work.",
  ],
  [
    "builtin-ask-chmod-recursive",
    500,
    String.raw`${SHELL}(re:\bchmod\b[^;&|]*\s(-[a-zA-Z]*R[a-zA-Z]*|--recursive)\b)`,
    "ask",
    "Recursive permission change.",
  ],
  [
    "builtin-ask-rm-recursive",
    400,
    String.raw`${SHELL}(re:\brm\b[^;&|]*\s(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b)`,
    "ask",
    "Recursive delete.",
  ],
];

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS tool_policy_rules (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      assessment_id TEXT REFERENCES assessments(id) ON DELETE CASCADE,
      priority INTEGER NOT NULL DEFAULT 0,
      tool_pattern TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('allow', 'deny', 'ask')),
      note TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_tool_policy_rules_scope
    ON tool_policy_rules(assessment_id, project_id, priority DESC, created_at)`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS tool_approvals (
      id TEXT PRIMARY KEY,
      assessment_id TEXT,
      thread_id TEXT,
      tool_name TEXT NOT NULL,
      tool_input_json TEXT NOT NULL DEFAULT '{}',
      action TEXT NOT NULL CHECK (action IN ('allow', 'deny', 'ask')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
        'pending', 'allowed', 'denied', 'timeout', 'cancelled'
      )),
      rule_id TEXT,
      requested_at TEXT NOT NULL,
      decided_at TEXT,
      decided_by TEXT,
      note TEXT NOT NULL DEFAULT ''
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_tool_approvals_pending_assessment
    ON tool_approvals(assessment_id, requested_at) WHERE status = 'pending'`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_tool_approvals_pending_thread
    ON tool_approvals(thread_id, requested_at) WHERE status = 'pending'`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_tool_approvals_requested
    ON tool_approvals(requested_at DESC)`;

  yield* sql`
    CREATE TABLE IF NOT EXISTS tool_audit (
      id TEXT PRIMARY KEY,
      assessment_id TEXT,
      thread_id TEXT,
      tool_name TEXT NOT NULL,
      input_digest TEXT NOT NULL,
      input_json TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL CHECK (action IN ('allow', 'deny', 'ask')),
      effective_action TEXT NOT NULL CHECK (effective_action IN ('allow', 'deny')),
      rule_id TEXT,
      approval_id TEXT,
      status TEXT NOT NULL CHECK (status IN (
        'allowed', 'denied', 'timeout', 'cancelled', 'completed', 'failed'
      )),
      output_digest TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_tool_audit_assessment
    ON tool_audit(assessment_id, created_at DESC)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_tool_audit_thread
    ON tool_audit(thread_id, created_at DESC)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_tool_audit_created
    ON tool_audit(created_at DESC)`;

  const seededAt = "1970-01-01T00:00:00.000Z";
  for (const [id, priority, pattern, action, note] of BUILTIN_RULES) {
    yield* sql`INSERT OR IGNORE INTO tool_policy_rules
      (id, project_id, assessment_id, priority, tool_pattern, action, note, enabled, builtin,
        created_at, updated_at)
      VALUES (${id}, NULL, NULL, ${priority}, ${pattern}, ${action}, ${note}, 1, 1,
        ${seededAt}, ${seededAt})`;
  }
});
