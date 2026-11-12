# Security workflows

A security workflow starts a thread from a template: a security assessment, a
finding verification, a fix candidate, security research, and more focused
reviews. The filled template is the thread's first message, and the thread is
the run. It works with any provider, with the tools that provider has.

Only run a workflow against a target you are authorized to test. Choosing a
template does not grant access or install tools.

## Start a run

Open the command palette and choose **Security workflows**, or choose **Start a
security workflow** on the new-thread screen. Pick a project, a template and a
model, then fill the template's inputs. Every template takes the target and the
authorized scope, exclusions and limits. Verification and fix templates also
take the finding, and a fix candidate takes the test command that proves it.

The run starts in the project folder with your default permission mode. A fix
candidate may change source files there; review them like any other thread's
changes.

On mobile, **Start a security workflow** is on the new-task screen and uses the
project and model of your draft.

## Find runs

A thread started from a template shows the template's name beside its title.
Click it, or reopen **Security workflows**, to see that template's runs in the
project.

## Repeat a run

**Schedule weekly** saves the filled template as a scheduled task. Each week it
starts a new run. Pause, change or delete it under **Settings → Scheduled
tasks**. Rewriting its prompt there turns it into an ordinary scheduled task.

## From an agent

Agents can list templates with `list_security_workflows`, start a run with
`run_security_workflow`, and repeat one with `schedule_task`.
