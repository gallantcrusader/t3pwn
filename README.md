<h1 align="center">T3Pwn</h1>

<p align="center">Coding agents for vulnerability research.</p>

<p align="center">
  <a href="#what-t3pwn-adds"><strong>Features</strong></a> ·
  <a href="#install">Install</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://github.com/pingdotgg/t3code">Upstream</a>
</p>

> [!IMPORTANT]
> T3Pwn is an unofficial fork based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. For the official app, go to [t3.codes](https://t3.codes).

T3Pwn runs the coding agents on your machine and adds what a security review needs. You say what the agents may test. They record what they find. You verify and fix each finding from one queue.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

Only test targets you are authorized to test.

## What T3Pwn adds

- **Engagement scope.** List the hosts, address ranges, URLs, and paths that agents may test. Every agent is told the scope on each turn. With Claude, a tool call that names an out-of-scope destination is refused before it runs. Every edit is kept in the scope history, and you can restore an earlier revision.
- **Findings.** Agents record each finding with its evidence and a suggested fix. Review them in a queue sorted by severity, or on a board grouped by status. Merge the duplicates that repeated reviews report.
- **Security workflows.** Start a thread from a template, such as a security assessment, a finding verification, or a fix candidate. Choose **Verify** or **Fix** on a finding, and the run links back to it. Schedule a run to repeat each week.
- **Swarms.** Put up to eight agents on one goal. Each agent has its own thread and its own model. They coordinate in a shared forum, where you can answer their questions or change their direction.
- **Security skills and lessons.** Turn on built-in security methodologies for a project. Agents save lessons with source references and search them later. T3Pwn can also suggest lessons after a turn for you to approve.
- **Binary analysis check.** Settings reports whether a machine has what [0verse](https://github.com/0sec-labs/0) needs to analyze binaries with Ghidra.
- **Tools for agents.** Each feature has MCP tools. An agent can check the scope, record a finding, start a workflow, or start a swarm.

The scope is not a sandbox. Other providers are told the scope but are not blocked. [Engagement scope](./docs/user/project-settings.md#engagement-scope) lists what is checked and what is not.

## What it keeps

Everything in T3 Code still works. You can change models in the middle of a thread, give each thread its own worktree, and open a pull request with one button. You can also run agents on another machine and approve their next step from your phone.

## Install

T3Pwn has no releases and no packages. Build it from source.

Install [Vite+](https://viteplus.dev/guide/), then clone the repository and start it:

```sh
curl -fsSL https://vite.plus | bash
git clone https://github.com/gallantcrusader/t3pwn.git
cd t3pwn
vp i
vp run dev
```

Open the pairing URL that the dev runner prints. The [development runbook](./docs/operations/00_development.md#first-checkout) has the Windows steps and the other dev commands.

### Desktop app

Each command writes an unsigned build to `release/`:

| Platform | Command                     |
| -------- | --------------------------- |
| macOS    | `vp run dist:desktop:dmg`   |
| Linux    | `vp run dist:desktop:linux` |
| Windows  | `vp run dist:desktop:win`   |

### Phone

The T3 Code apps in the app stores do not have these features. Build the mobile app from this repository with the [mobile README](./apps/mobile/README.md).

### Sign in to an agent

T3Pwn needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent.

## Documentation

- [Engagement scope](./docs/user/project-settings.md#engagement-scope)
- [Findings](./docs/user/project-settings.md#review-security-findings)
- [Security workflows](./docs/user/security-workflows.md)
- [Swarms](./docs/user/swarms.md)
- [Security skills and lessons](./docs/user/project-settings.md#security-skills-and-learning-memory)
- [Binary analysis with 0verse](./docs/user/project-settings.md#binary-analysis-with-0verse)

[All docs](./docs/README.md) has the full list, which includes the T3 Code guides. Those guides still use the T3 Code name.

## Contributing

T3Pwn follows the `main` branch of [T3 Code](https://github.com/pingdotgg/t3code). If a bug is not in one of the features above, it probably belongs upstream. Read the upstream [CONTRIBUTING.md](./CONTRIBUTING.md) before you report it there.

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks

T3 Code, T3 Connect, T3 Tools, and the T3 logos are trademarks of T3 Tools, Inc. This README uses those names only to say what T3Pwn is forked from.

The MIT license covers the source code only. A build from this repository still shows the T3 Code name and icons. Replace them before you publish or redistribute a build. [TRADEMARK.md](./TRADEMARK.md) has the full policy.
