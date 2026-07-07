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
