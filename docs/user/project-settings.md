# Project settings and scheduled tasks

Use the Settings filter to select a machine or project. **All environments** changes connected machines only. **Mixed** means they disagree. Choose the layers icon to inspect overrides. **Inherit** falls back from project to environment, then [`t3.json`](./t3-json.md), then built-in defaults. Appearance and confirmations stay on this device.

In **Settings → Projects** pin, archive or restore a project (under **Organize** on mobile). Connect every machine with that project first. Archiving keeps threads, files and settings.

## Worktree settings

In **Settings → Worktrees**, choose branch naming, submodule depth and the location for new worktrees. If a folder inside another repo can't start a worktree, add the repo root or initialize and commit a separate repo there.

For sparse checkout set `worktreeSparsePatternsPath` in `t3.json` to a repo-relative file of non-cone Git patterns (Git 2.35+). Select **Skip** for submodules to avoid initializing excluded ones. See [multi-repo projects](./multi-repo-projects.md).

### Storage cleanup

**Settings → Worktrees → Cleanup** is off by default. Choose inactivity, settlement or merge rules. **Settings → Maintenance → Cleanup → Delete now** runs them immediately. Active sessions and shared worktrees are protected.

- **Uncommitted changes** protects tracked edits and untracked files. **Edited tracked files** protects only tracked edits. To keep ignored files like `.env` choose **Any local files**. Even protected worktrees can lose ignored `node_modules` and, except under **Any local files**, tagged caches. Reinstall dependencies manually.
- Sending another message recreates a removed worktree on its branch or commit. **Scratch files have no Git recovery.** Inactivity and settlement rules also apply to scratch folders unless they contain a repository or enabled scheduled task.

## Keep the default branch current

Enable **Settings → Source control & issues → Automatically pull** for clean default branches with an upstream. Local changes or commits block the fast-forward, and so does an ignored file that the new commits would replace.

## Scheduled tasks and webhooks

Open **Settings → Scheduled tasks**. Choose a new thread each run, continue one conversation or start fresh in the same thread. **Queue** waits for an active turn. **Steer or start** sends during it where supported. Settle the target to hide it. Archiving blocks runs and deleting it deletes bound tasks.

- **Once** uses your local time and catches up when the server returns. Recurring fixed times use the environment's time zone. A slot more than ten minutes late is missed.
- Use **Run now** to test (except webhooks). Pause or resume from the list. Successful silent checks can settle without a notification.

### Webhook automations

Choose **On webhook** as a task's schedule to trigger runs from external services (e.g., GitHub PR or CI events). A public URL requires a [T3 Connect](./remote-access.md) tunnel; click **Rotate** to invalidate and replace the URL.

- **Prompt placeholders**: Insert `{{body.path}}`, `{{headers.name}}`, `{{query.name}}`, `{{body}}`, or `{{request}}`. Missing values render empty.
- **Untrusted input protection**: Placeholder values are wrapped in `<webhook-data-…>` tags, and `$`/`@`/leading `/` tokens are neutralized so untrusted payloads can't invoke skills or commands.
- **Signatures** (web/desktop setup): Enable **Require signature** to verify HMAC signatures (for GitHub, keep `x-hub-signature-256`, hex, and `sha256=` prefix with the same secret and `application/json`).
- **Filters**: Add conditions (using paths without braces, e.g. `headers.x-github-event` equals `pull_request`, or `body.action` is one of `opened, reopened`). All filters must match; non-matching requests are logged as **Filtered**.
- **Deduplication & coalescing**: Set a **Duplicate request key** (e.g. `{{headers.delivery-id}}`; ignores repeats for 7 days) or a **Coalesce key** with a 10–3600s window (default 120s; runs once with the latest payload when the window closes). Coalesced updates are rate-limited to 60/min (`HTTP 429`).
- **Offline delivery**: By default, offline environments return an error. Enable **Settings → Sharing & access → Hold webhooks while offline** to buffer T3 Connect webhooks for up to 24 hours, and optionally set **Skip requests older than** on the task.
- **Debugging**: Open **Deliveries** from a task's menu (web/desktop) to inspect recent payloads and rendered prompts.

## Review security findings

On web and desktop, open **Findings** from the sidebar or command palette and choose a project
and environment. Ask an agent to record findings during a review. The queue lists open and
confirmed findings first, highest severity at the top; the board groups findings by review status.
Move a card to a column or use its status selector to confirm, close, or reopen it.

Select a finding to read its evidence and suggested fix. Source locations open the file preview
in the originating thread, or in a project draft if that thread is unavailable. Use **Refresh**
to load findings reported by an agent or reviewed on another device. Findings stay with the project
when their originating thread is removed.

When several reviews report the same issue, open the finding you want to keep, choose **Merge
duplicates** and select the others. They leave the queue and board, and the finding lists each
under **Also reported by** with its thread, report time and evidence. **Unmerge** makes a report
its own finding again, with the status it had. Deleting a finding restores the reports merged into
it. Agents can merge duplicates too, and a retried report with the same idempotency key does not
add a second finding.

**Verify** and **Fix** start a [security workflow](security-workflows.md) with the finding filled
in. The finding then lists its **Workflow runs**: the thread, its status, and the commits made in
the run's checkout while it worked. A run whose thread was deleted stays listed as unavailable.

On mobile, **Settings → Projects** shows a read-only findings list for the selected project’s
connected checkouts, including which threads also reported a merged finding. Review statuses and
evidence, merge, and start workflows on web or desktop.

## Security skills and learning memory

Choose a project in **Settings → Projects** to browse its saved lessons and built-in security
skills. Search lessons by text or source file, edit their text, or delete lessons that no longer
apply. Select a source reference to open its file at the cited line in the thread's file preview.
References describe code at the time of the lesson; verify them against the current source.

Security skills are disabled by default. Enable the methodologies you want agents to use for this
project. Agents discover and load enabled skills when relevant, and search lessons on demand;
saved lessons are not automatically added to every prompt. Skills and lessons belong to the
selected project on its environment, including when you connect remotely. Mobile provides a
read-only, searchable lesson list in the project's settings.

### Suggested lessons

Agents save a lesson only when they decide to. To catch the rest, turn on **Suggest lessons after
turns** for the project. It is off by default. When a turn that used tools finishes, the
[text generation model](./text-generation.md) reads that turn's messages and the files it touched,
and proposes up to three lessons with source references. This uses one text generation request per
turn.

Suggestions wait under **Suggested lessons** until you review them. Agents cannot see or approve
them.

- **Approve** saves the suggestion as a lesson. **Edit** first to change its wording.
- **Discard** removes it from the list. The ten most recent discards stay under **Recently
  discarded**, where **Restore** brings one back. A discarded suggestion is not proposed again
  while it is listed there.

A project holds at most 50 unreviewed suggestions; turns stop adding more until you review some.
On mobile you can approve, discard and restore suggestions. Turn the setting on or off on web or
desktop.

## Engagement scope

An engagement scope lists the targets agents are authorized to test from one checkout. Set it in
**Settings → Projects → Engagement scope**, one target per line:

| Rule                            | Matches                                                                    |
| ------------------------------- | -------------------------------------------------------------------------- |
| `app.example.com`               | That host on any port and path. Not its subdomains.                        |
| `*.example.com`                 | Every subdomain. Not `example.com` itself.                                 |
| `192.0.2.0/24`, `2001:db8::/32` | Literal addresses in the range. Names are never resolved.                  |
| `https://example.com/api`       | That scheme, host, and port, under that path: `/api/v1` but not `/apikey`. |
| `/srv/repo`                     | Files under that directory on the environment, after resolving symlinks.   |

Notes are free text for constraints such as testing windows. Saving an empty list authorizes
nothing. **Remove scope** turns checks off and records the removal in **Scope history**. Each
revision shows who changed it, when, and which targets or notes changed. The first revision of an
imported scope shows the import time and an unknown author.

If someone changes the scope while you edit it, Settings shows the latest revision and keeps your
draft. Choose **Reapply my edits**, review the combined scope, then save it. **Restore** saves the
selected revision's targets and notes as a new revision. To change or restore a scope, you need
permission to change the environment's settings.

The thread header shows the active scope. Mobile shows the current revision, author, and time in
the thread and in project settings.

Keep rules narrow. A host rule beside a URL rule allows the whole host, and `localhost` is a
target like any other: add it if agents should test a local server.

### What is enforced

Every agent is told the scope on each turn and can call `check_scope` and `get_scope`. Agents
cannot change a scope.

With Claude, T3 Code also refuses a tool call before it runs, in every permission mode, when it
names an out-of-scope destination:

- a `WebFetch` URL;
- an HTTP(S) URL passed to a network client such as `curl`, `wget`, `httpie`, `ffuf`, `sqlmap`, or
  `nuclei`, or written in inline `python -c` or `node -e` code;
- an IP address or CIDR range passed to `nmap`, `masscan`, `nc`, and similar tools.

A URL that cannot be read literally, such as `https://$HOST/`, is refused too. Commands that only
mention a URL, like a commit message, `git clone`, or a package install, are left alone.

Codex, Cursor, Grok, OpenCode, Antigravity, and Kiro are not blocked: T3 Code has no reliable way to
stop their tool calls, so they rely on the instructions and `check_scope`.

The scope is not a sandbox for any provider. Destinations in variables, files, and scripts, bare
host names, redirects, DNS results, and other MCP servers are not checked. Use a network boundary
outside T3 Code when an engagement needs a hard limit.

## Binary analysis with 0verse

[0verse](https://github.com/0sec-labs/0) is 0's binary-analysis toolkit, built on Ghidra. T3 Code
does not bundle or install it. **Settings → Projects → Binary analysis** reports whether the
environment has what 0verse needs: a Java runtime, the Ghidra headless launcher, the 0verse
command, and the 0verse MCP module. It looks at `PATH`, `JAVA_HOME`, `GHIDRA_INSTALL_DIR` or
`GHIDRA_HOME`, and the runtime file 0's setup writes (`~/.0/zeroverse-runtime.json`, or the path in
`ZERO_0VERSE_RUNTIME_CONFIG`). A detected tool is not proof of a working decompiler.

To set it up on the machine that runs your provider:

1. Install a JDK and an official Ghidra release, and set `GHIDRA_INSTALL_DIR`.
2. Clone [0](https://github.com/0sec-labs/0) and run `npm run setup:0verse` in it. It prints the
   Python path it configured.
3. Add 0verse to your provider's own MCP configuration. T3 Code has no MCP server settings of its
   own, so this is done per provider. For Claude or Cursor, under `mcpServers`:

   ```json
   {
     "0verse": {
       "command": "/absolute/path/to/0/0verse/.venv/bin/python",
       "args": ["-m", "zeroverse.mcp"],
       "env": {
         "GHIDRA_INSTALL_DIR": "/absolute/path/to/ghidra",
         "JAVA_HOME": "/absolute/path/to/jdk"
       }
     }
   }
   ```

   Codex takes the same command and arguments under `[mcp_servers.0verse]`.

4. Start a new thread so the provider loads the server.

Binary analysis can run the binary under test. Keep that inside an environment you are willing to
lose.
