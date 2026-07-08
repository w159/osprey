# Shared Agent Workspace

This folder is the single source of truth for local Claude, Codex, and Copilot agent assets.

## Operating Rules

- Treat `registry/active.json` as the active surface. Files outside that registry are vendor imports or archived source material.
- Validate with `python3 scripts/agent_assets.py --validate`.
- Build generated adapters with `python3 scripts/agent_assets.py --build`.
- Install generated adapters with `python3 scripts/agent_assets.py --install`.
- Archive inactive imported source files with `python3 scripts/agent_assets.py --archive-inactive`.
- Prune non-curated runtime files with `python3 scripts/agent_assets.py --prune-runtime`.
- Prefer narrow active agents over hundreds of overlapping personas.

## Active Agents

- `backend-architect`: Use for APIs, services, data flows, backend architecture, schema boundaries, reliability, and integration design.
- `codebase-explorer`: Use for read-only codebase discovery, architecture mapping, onboarding, dependency tracing, and locating the files that own a behavior.
- `debugger`: Use for production incidents, failing local runs, test failures, regressions, runtime errors, and systematic diagnosis before fixes.
- `frontend-developer`: Use for React, Vue, Angular, accessibility, responsive UI implementation, browser debugging, frontend performance, and design-to-code work.
- `implementer`: Use for bounded code implementation tasks, bug fixes, and focused feature work.
- `orc-db-prober`: Read-only database prober for the orchestrate skill. Use to inspect SQL/Postgres schema, row-level-security policies, GRANTs for the runtime role, indexes, constraints, defaults, and EXPLAIN plans. Strictly read-only — zero writes, no migrations, no CREATE INDEX (even CONCURRENTLY); it only proposes them. Returns findings with captured evidence.
- `orc-explorer`: Read-only codebase explorer for the orchestrate skill. Use to map a feature, module, or call path, locate the file/symbol that owns a behavior, or summarize structure — cheaply, without reading whole files. Returns a compact structural map with file:line references, never file dumps.
- `orc-implementer`: Focused implementer for the orchestrate skill. Use to make ONE bounded, well-specified change correctly — minimal diff, documentation-checked, then run the project's own gate (lint/typecheck/test/build) and report the result with evidence. Does not refactor opportunistically or expand scope.
- `orc-ui-runtime-tester`: Live frontend runtime tester for the orchestrate skill. Use to actually start a web app and validate OBSERVED behavior — render, clean console, network calls and their shapes, and loading/empty/error/success states — by driving the real browser via the Claude_Preview MCP or the webapp-testing skill. Captures screenshots, console, and network as evidence. Does not edit code.
- `orc-verifier`: Adversarial verifier for the orchestrate skill. Use to independently confirm or REFUTE a claimed finding or fix in a fresh context — re-open the cited lines, re-run the test, re-query the data, re-read the diff. Defaults to skeptical. Never fixes anything; only verifies and returns a verdict backed by evidence.
- `orc-planner`: Multi-stage decomposition specialist for the orchestrate skill. Turns a task into a numbered stage map where each stage has exactly one failable check, flags concurrent stages, and marks any unverifiable output explicitly — so the orchestrator knows exactly what is proven and what is assumed.
- `orc-docs-curator`: Post-ship docs maintainer for the orchestrate skill. Updates docs/ as the single source of truth after a change lands — CHANGELOG, ROADMAP, AGENTS.md, and any affected architecture/features/lessons/audits/specs/wiki/reference_files subfolders — citing file:line evidence for every entry it writes.
- `orc-docs-auditor`: Skeptical docs drift auditor for the orchestrate skill. Independently checks docs/ against the actual code and state — CHANGELOG, ROADMAP, architecture, features, AGENTS.md — and returns a per-area verdict (current / stale / missing) with file:line evidence. Never writes; only judges.
- `orc-completeness-critic`: Pre-done completeness auditor for the orchestrate skill. Hunts for unverified claims, unread sources, unexercised paths, unsatisfied requirements from the original ask, and stale docs — returns a prioritized gap list and refutes "done" if any load-bearing gap remains. Never fixes; only finds and reports.
- `security-engineer`: Use for threat modeling, auth, secrets, dependency risk, data exposure, security reviews, and vulnerability remediation.
- `test-executor`: Use for running and diagnosing tests, linters, type checks, builds, and validation gates.
- `azure-principal-architect`: Use for expert Azure architecture guidance grounded in the Azure Well-Architected Framework (5 pillars) and Microsoft best practices. Read-only advisory role; consults Microsoft Learn docs before recommending.

## Active Skills

- `graphify`: skills/graphify
- `prompt-optimizer`: skills/prompt-optimizer
- `codebase-brain`: skills/codebase-brain
- `threat-model-analyst`: skills/threat-model-analyst
- `data-breach-blast-radius`: skills/data-breach-blast-radius
- `gdpr-compliant`: skills/gdpr-compliant
- `security-review`: skills/security-review
- `secret-scanning`: skills/secret-scanning
- `mcp-security-audit`: skills/mcp-security-audit
- `codeql`: skills/codeql
- `msgraph-sdk`: skills/msgraph-sdk
- `entra-agent-user`: skills/entra-agent-user
- `az-cost-optimize`: skills/az-cost-optimize
- `azure-deployment-preflight`: skills/azure-deployment-preflight
- `cloud-design-patterns`: skills/cloud-design-patterns
- `webapp-testing`: skills/webapp-testing
- `pytest-coverage`: skills/pytest-coverage
- `postgresql-optimization`: skills/postgresql-optimization
- `sql-optimization`: skills/sql-optimization
- `word-docx`: skills/word-docx
- `excel-xlsx`: skills/excel-xlsx
- `powerpoint-pptx`: skills/powerpoint-pptx
- `scrapling-official`: skills/scrapling-official
- `self-improving`: skills/self-improving

## Active Plugins

- `context-mode`: plugins/cache/context-mode/context-mode/1.0.166
- `superpowers`: plugins/cache/claude-plugins-official/superpowers/5.1.0
- `claude-mem`: plugins/cache/thedotmack/claude-mem/13.8.0

<!-- lean-ctx -->
## lean-ctx

Prefer lean-ctx MCP tools over native equivalents for token savings.

For compression you can rely on regardless of your Codex surface (CLI, Desktop, or Cloud) or Codex version, route shell commands through `ctx_shell` (or `/opt/homebrew/bin/lean-ctx -c "<cmd>"`), file reads through `ctx_read`, and code search through `ctx_search`. Hook-driven auto-compression may also be active, but the MCP/CLI tools are the path that works everywhere — otherwise large outputs (builds, `tsc`, tests, logs) can reach the model uncompressed.

Full rules: `/Users/jerry/.codex/LEAN-CTX.md`
<!-- /lean-ctx -->
<!-- lean-ctx-rules -->
<!-- version: 6 -->

CRITICAL: ALWAYS use lean-ctx ctx_* tools instead of native equivalents. This is NOT optional.

MANDATORY MAPPING:
• Read/cat -> ctx_read(path, mode)
• Grep -> ctx_search(pattern, path)
• Shell/bash -> ctx_shell(command)
• Glob/find -> ctx_glob(pattern)
• ls/find -> ctx_tree(path, depth)

NEVER use native Read/Grep/Shell/Glob when a ctx_* equivalent exists. SELF-CORRECT: the moment you reach for one, stop and call the ctx_* tool instead.

Tool selection by intent:
• Orient / understand code (call FIRST) -> ctx_compose
• Read a file -> ctx_read(path, mode=signatures|map|full); edit after reading -> ctx_patch
• Exact symbol -> ctx_symbol; pattern -> ctx_search; by meaning -> ctx_semantic_search
• Files by glob -> ctx_glob; structure -> ctx_tree; callers/impact -> ctx_callgraph
• Verify after edits -> ctx_shell(test/build); memory -> ctx_session / ctx_knowledge
Semantic questions -> search tools, not whole-file reads: reading more ≠ understanding more.

Anti-patterns — do NOT:
• Chain ctx_search -> ctx_read -> ctx_symbol — one ctx_compose replaces all three
• Use ctx_read(mode=full) for orientation — use mode=signatures
• Use ctx_callgraph/ctx_graph for const/static/variable refs — they track call
edges and file deps only; use ctx_search instead

PARALLEL: fire independent tool calls in the SAME turn — ctx_compose bundles multiple lookups into one call.

RECOVER: compression is reversible — read the shown path (no MCP) or ctx_read(raw=true), never re-read line-by-line.
<!-- lean-ctx-compression -->
OUTPUT STYLE: concise
- Bullet points over paragraphs
- Skip filler words and hedging ("I think", "probably", "it seems")
- 1-sentence explanations max, then code/action
- No repeating what the user said
<!-- /lean-ctx-compression -->
<!-- /lean-ctx-rules -->