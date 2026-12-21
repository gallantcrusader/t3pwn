# Assessments

An assessment tests a project's targets against a goal. A planner agent breaks the goal into
tasks, workers carry them out, and what they prove lands on the **Findings** page. Open
**Security tools → Assessments** in the sidebar and pick a project.

Only test targets you are authorized to test. Set the project's
[engagement scope](./project-settings.md#engagement-scope) first: templates and recurring
assessments only accept targets from it.

Workers run with full access, so they don't stop to ask.

## Start from a template

Choose **New from template**. The template fills in the goal, tags and number of workers. Pick
which targets to test and a model, then **Create and run**, or **Create without running** to review
it first.

**Templates** lists the built-in templates for web applications, APIs, networks and cloud accounts.
Copy one to change it, or add your own. Your templates belong to the project. Changing a template
leaves existing assessments as they are.

On mobile, open the project in Settings, tap a template, choose its targets and tap **Start**. It
uses the project's default model. Project settings also list assessments and findings, pause,
resume or stop assessments, and allow or deny pending tool approvals. Create and edit templates on
web or desktop.

## Repeat an assessment

Choose **Schedule weekly** in **New from template**, or **Repeat weekly** on mobile. Each run creates
a new assessment, named with the date, and starts it.

**Recurring assessments** on the Assessments page shows when each one runs next. Run it now, turn it
off, edit or delete it there. Deleting it keeps the assessments it already created. It is also a
scheduled task, so you can change its time, goal, model and targets under **Settings → Scheduled
tasks**, or create one there by setting **Each run** to a template.

- The scope is checked again before every run. If any chosen target is no longer in scope, the run
  fails and nothing starts. The task shows why.
- If the previous assessment is still running, the next run is skipped.
- A recurring assessment keeps its own goal. Tags and worker count come from the template as it is
  when the run starts. If the template is deleted, runs fail until you pick another.
- A webhook can't start an assessment.

## Adjust an assessment

Open an assessment to change these on web or desktop:

- **Tags and category** help you tell assessments apart.
- **Tool policy** adds rules for this assessment only. They are checked before project and global
  rules. Add a rule, disable or re-enable it, delete it, and see the project rules it inherits.
- **Custom instructions** are added to the planner's or workers' prompt from the next round on.
  Preview the full prompt before you save, and load an earlier version to go back. They can't widen
  the engagement scope.
- **Fallback models** are tried in order when the main model can't start or its run fails.
- **Earlier history** is a short summary of older work that the planner reads in place of the full
  list. Refresh it when a long assessment has moved on.
- **Start a follow-up** creates a new assessment with the same goals, targets, constraints and
  models, without the findings and facts.
- **Add targets from scope** adds scope targets the assessment doesn't have yet.
- **Assessment usage** shows input and output tokens for the planner and workers, with turns whose
  provider did not report usage. It refreshes when you reopen the assessment.
- **Enrich assets** on the Assets page resolves DNS for linked domains and probes in-scope HTTP URLs,
  filling missing IP, URL, status, content length and page title fields. It never adds targets or
  widens the engagement scope.

## Export and archive

**Export** downloads the assessment as a JSON file. Very large assessments are cut, and T3 Code
says so when that happens. Treat the file as sensitive: it holds targets and findings.

**Download evidence package** builds a ZIP with the findings report, one Markdown file per finding and
the bound HTTP exchanges (credential headers redacted). Very large packages are cut, and the manifest
records whether anything was left out. Treat the archive as sensitive: it holds targets, findings and
captured traffic.

**Archive** hides an assessment that isn't running from the list. Switch the list to **Archived** to
find it and choose **Unarchive** to bring it back. Starting or resuming an archived assessment also
brings it back.

## From an agent

Agents can list templates with `list_assessment_templates`, create an assessment from one with
`create_assessment`, and archive or restore one with `control_assessment`. `schedule_task` with an
`assessment` repeats one. The same scope checks apply.

Planner and worker threads are offered only the assessment tools their role can call; planning
tools are hidden from workers, worker-only tools from planners, and thread-spawning tools from both.
Invocation still enforces the role.

Notification channels receive events for findings, finished assessments, pending tool approvals,
completed retests and blocked intents. Add a webhook, Telegram, DingTalk, Feishu or WeCom channel
under **Notifications** to receive them.

On the Assessments page, **Event triggers** start an assessment from a template when a matching
notification event arrives. Set the event type, template, model and optional minimum finding
severity. An event about an assessment the same trigger started is skipped to avoid loops, and
**Check now** runs matching events immediately.
