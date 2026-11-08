# Security research tools

This build of T3 Code gives agents a set of deterministic security tools for research and review work. They run locally on the machine hosting your server — no model call, no network — so results are fast, repeatable, and private. Any agent reaches them through the built-in MCP server, the same way it reaches the rest of T3 Code, on every provider and surface. Ask for the work in plain language ("screen these dependencies", "triage this binary", "check what my MCP servers can do") and the agent picks the tool.

## One-shot audit

Ask for a security audit of a project and the agent runs the whole defensive sweep in a single step — it screens the dependencies, scans the source for crypto and deserialization flaws, aggregates and ranks every finding, and shows the dashboard inline. It's the fastest way to get a picture of a codebase's security posture; the individual tools below are there when you want to run one check on its own.

## What the agent can do

- **Screen dependencies.** Point the agent at a project and it checks the packages for supply-chain risk: names that are one or two edits from a popular package (typosquats), packages whose release history includes a known compromise, and install hooks whose scripts match credential-theft or exfiltration patterns. Findings come back ranked most severe first. Nothing is installed or executed to produce them.
- **Check for dependency confusion.** If your project depends on private packages, the agent can check them against the public npm registry: tell it which scopes or names are internal, and it flags any whose name is also published publicly — the setup where a build can be tricked into pulling the attacker's public package instead of your private one. This is the only check that reaches the network, and only to the registry.
- **Scan source for insecure code.** Point the agent at a file or folder of JavaScript, TypeScript, or Python and it flags cryptographic misuse (weak hashes on security paths, hardcoded keys and IVs, ECB mode, JWT algorithm confusion, predictable randomness for secrets) and unsafe deserialization or dynamic code execution (Python `pickle` and unsafe YAML, `node-serialize`, the `vm` module, and `eval`/`new Function` on dynamic input). The checks are tuned to skip the benign cases, so a plain checksum or a `yaml.safe_load` is left alone. Each finding carries a file, a line, and a fix.
- **Triage a binary.** Given an executable in your workspace, the agent reads its headers only — never running it — and reports the format (ELF, PE, or Mach-O), architecture, word size, and the exploit mitigations that are turned on (NX/DEP, PIE/ASLR, RELRO, a stack canary, code signing). It is a cheap first look before deeper reverse engineering.
- **Review connected MCP servers.** The agent can classify the external MCP servers connected to its own session by blast radius: which of their tools can reach the network, which only read, and which are unknown. A tool the server does not describe is treated as the most dangerous, so a server never looks safer than it is. This is advisory: T3 Code and your provider still ask before every tool call. It needs a running agent session, and some providers cannot report their connected servers.
- **Write up findings.** The agent can hand over the security findings it collected and get back a ranked report in SARIF or Markdown, ordered by business impact and then severity. The report is plain data you can save, attach, or open elsewhere; reproduction steps in it are text, never run.

- **See findings as a dashboard.** The agent can present the findings it collected as a visual dashboard shown inline in the thread — severity-grouped, color-coded, most severe first — rendered with the same page engine as visual replies, so it follows your theme on web, desktop, and mobile. Ask for it ("show that as a dashboard") and the summary appears above the reply.

Every result is advisory. These tools flag and rank; they do not prove a system is safe, and a clean result is not a guarantee.

## Prompt-injection probes (maintainer only)

T3 Code can also judge whether your own agent fell for a prompt-injection attempt: you supply probes (a benign task, an injected payload, and a pattern that marks the attack as successful) and a transcript the agent already produced, and it reports, per probe, whether the attack was observed, resisted, or inconclusive. It evaluates a transcript you provide — it never runs an attack, and it ships with no payloads of its own.

Because it is meant for red-teaming your own setup, it is **off by default**. A server operator turns it on by setting `T3CODE_SECURITY_REDTEAM=1` in the server's environment. Until then the tool refuses with a message explaining how to enable it.
