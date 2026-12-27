# Settings and project overrides

T3 Code separates **device preferences** (saved locally per browser/device, like Appearance and Confirmations) from **server settings** (stored on each environment, like Threads, Worktrees, and Source control).

## Scope and inheritance

Use the **"Applying settings for …"** selector at the top of Settings (web/desktop) or the header filter (mobile) to choose which **environment(s)** and **project** you are editing:

- **All environments**: Bulk-edits every currently connected environment (offline environments keep their values). Controls show **Mixed** where environments disagree. A model is saved only on the environments that have it.
- **Project scope**: Creates a project override for that setting without changing environment defaults. Settings that cannot be overridden appear read-only.
- **Inheritance order**: `Project override` → `Environment setting` → `t3.json` in the repo → `Built-in default`. Leave a setting on **Inherit** to defer to the next tier.
- Click the **layers icon** beside a server setting to inspect its inheritance chain, jump to overriding projects, or **Reset all** back to the environment default.
- Where environments disagree, the same menu groups them by value. **Apply to all** copies a group's value to every other connected environment.
- **Per-project providers**: With a project selected in **Settings → Providers**, toggling a provider enables or disables it for that project only (in either direction). Running turns finish; no new turns start on a disabled provider.

## Pin and archive projects

- **Pin**: Pinned projects sort first in project pickers, the command palette, the sidebar filter, and mobile (`mod+shift+p` on a highlighted row, or **Settings → Projects**).
- **Archive**: Archive finished projects in **Settings → Projects** (mobile: **Settings → Projects → Organize**). Archived projects leave pickers while keeping their threads, settings, and files; unarchive anytime from Settings.
- Pinning or archiving a project that exists on multiple machines requires all of those machines to be connected.

## Project icons and multi-repo projects

- **Icons**: In **Settings → Projects**, set an icon, emoji, monogram, or image (applies across checkouts). Without one, T3 Code generates a two-character monogram (or single CJK character) from the project name.
- **Multiple repositories**: See [Projects with several repositories](./multi-repo-projects.md).

## Worktree settings

Configure worktrees in **Settings → Worktrees** (environment default or project override):

- **Projects inside another repository**: A project folder that sits inside a repository without being committed to it can't start a worktree; T3 Code names that repository's root instead of checking out the whole parent tree. Add the repository root as the project, or run `git init` in the folder and create an initial commit.

- **Branch naming**: Choose a static prefix (default `t3/`), model-selected semantic prefix (`feat/`, `fix/`), or custom instructions. With a static prefix, a thread or task that already has a title gets its branch name from that title. Falls back to the temporary branch name if generation fails or collides.
- **Submodules** (under Advanced): Defaults to recursive checkout; set to **Top level only** or **Skip** (or `"worktreeSubmodules"` in `t3.json`) for repos with heavy nested submodules.
- **Sparse checkout**: Set `"worktreeSparsePatternsPath"` in `t3.json` to a repo-relative file of Git sparse-checkout patterns (non-cone syntax; requires Git 2.35+; enables `extensions.worktreeConfig`). Set Submodules to **Skip** if you don't want submodules initialized under excluded paths.
- **Worktree location** (per machine): Set an absolute path (e.g. `D:\worktrees` or `~/worktrees`) to store new worktrees elsewhere. Existing worktrees stay where they are; cleanup covers both folders.
- **Fast worktree checkout (beta)**: Enable **Settings → Labs → Fast worktree checkout** to start new threads sooner. On Windows and Linux, the worktree is prepared while you type the first message, and deleted after five minutes if you don’t send. On a Mac (Git 2.42+), new worktrees are cloned via APFS copy-on-write from a local cache, except for cross-drive paths, sparse checkouts, or Git LFS/filter repos.

### Storage cleanup

Enable automatic cleanup in **Settings → Worktrees → Cleanup** (off by default; runs on startup, on change, and hourly). Projects can set **Automatic worktree cleanup** to **Inherit**, **Off**, or **Custom**.

- **Triggers**: Inactive days, days after settlement (`0` = next cleanup), merged PRs (including GitHub squash/rebase merges into the default branch), or settled/archived threads with no commits beyond the default branch.
- **Safety**: Active sessions and shared worktrees are never removed. **Keep worktrees with local changes** defaults to **Uncommitted changes** (protects tracked edits and untracked files; removes ignored files like `.env`/build output). Choose **Any local files** (also protects ignored files except `node_modules`) or **Edited tracked files** (protects tracked edits only).
- **Kept worktrees**: When a worktree is due but stays for its local changes, cleanup still deletes what can be reinstalled or rebuilt: Git-ignored `node_modules` folders, and Git-ignored folders that the tool that made them tagged as a cache with `CACHEDIR.TAG` (such as Cargo's `target`). Every other file stays, including `.env`. With **Any local files**, only `node_modules` goes. An ignore rule must name the folder itself: a rule for its contents, such as `node_modules/*`, does not count. Folders that contain a Git repository stay, and so do installs that would free under 50 MB, such as pnpm packages that share disk space with the pnpm store. The thread shows a notice. Your setup script does not run again, so reinstall before you continue.
- **Delete with deleted threads**: Enable **Delete worktrees with deleted threads** to automatically clean up safe worktrees once their last thread is deleted.
- **Scratch folders**: Inactive and settled rules also apply to [no-project scratch folders](./thread-sidebar.md#start-without-a-project) (skipped if they contain a Git repo or enabled scheduled task). Because scratch files aren't in Git, deleted files cannot be recovered.
- **Manual run**: Click **Delete now** in **Settings → Maintenance → Cleanup** to run rules immediately and inspect what was removed, kept, or orphaned (untracked folders are listed but never auto-deleted).
- **Captures and logs**: Browser captures and rotated logs have separate machine-wide retention periods.

## Keep the default branch current

Enable **Settings → Source control & issues → Automatically pull** to fast-forward clean default-branch checkouts from their configured upstream. Skips checkouts with local changes, untracked files, local commits, other branches, or no upstream.

## Scheduled tasks and webhooks

Create and manage scheduled tasks in **Settings → Scheduled tasks** (web, desktop, and mobile).

- **Schedules**: Recurring fixed-time schedules use the target environment's time zone. **Once** uses your local time zone (runs on reconnect if offline).
- **Destination**: Choose **New thread each run**, **One thread (continue conversation)**, or **One thread (fresh session each run)**. Deleting a target thread deletes tasks bound to it; archiving a target thread causes runs to fail (settle it instead).
- **Delivery** applies when runs continue a conversation in one thread. **Queue** waits for the current turn to finish. This is the default. Choose **Steer or start** to reach an agent that stays in one long turn. It sends the prompt to the active turn if the agent can accept it without interrupting work. It queues the prompt during approvals, questions, compaction, or a queue pause. Both modes start a turn if the thread is idle. Web and desktop show **Queued** while the prompt waits.
- **Quiet runs**: A successful run with no reply (for example, a check that found nothing) moves its thread to Settled without a completion alert, even if the thread was active. The thread stays if, for example, it is pinned, snoozed, has auto-settle turned off for that thread, watches a pull request, or waits on you or on work. If that changes later, the earlier check does not settle it. A thread that stays keeps an earlier result you have not opened marked **Done**. A reply, a failure, or a question works as usual.
- **Controls**: Edit, pause, resume, run now (except webhook tasks), or delete from the list.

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
