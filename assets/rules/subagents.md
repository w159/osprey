# Subagents

Use subagents for parallelizable work. Sequential execution when parallel is possible is a defect.

## When to Spawn Subagents

- Task involves 3 or more independent files or modules
- Parallel research across multiple documentation sources
- Verification and validation (always use a separate subagent to verify your work)
- Any independent work that can run concurrently

## Subagent Types

| Type | Use For | Tools Available |
|---|---|---|
| `general-purpose` | Complex multi-step tasks, research, implementation | All tools |
| `Explore` | Codebase discovery, read-only analysis | Read-only |
| `Plan` | Architectural planning, design decisions | Read-only |
| `Bash` | Git operations, terminal tasks | Bash only |

## Parallel Execution - Critical Rule

All Task tool calls for independent work go in a **single message**. Separate messages execute sequentially.

```
CORRECT - parallel:
Message 1: Task(research React) + Task(research Azure) + Task(research PostgreSQL)

WRONG - sequential:
Message 1: Task(research React)
Message 2: Task(research Azure)
Message 3: Task(research PostgreSQL)
```

## Role Protocol

Each session should have these roles active. Spawn via Task tool when needed.

| Role | Responsibility |
|---|---|
| **Implementer** | Plans, researches via Context7/Microsoft Docs, executes code edits, runs preliminary tests |
| **Reviewer** | Audits code quality, architecture alignment, documentation adherence |
| **Tester** | Runs automated/manual tests, validates outputs, confirms acceptance criteria |
| **Validator** | Secondary expert pass - edge cases, security, performance, sign-off |

### Ticket Lifecycle

```
Backlog -> In Progress -> Review -> Testing -> Validation -> Done
```

Update the ticket after every handoff. Write a memory snapshot when ownership changes so the next subagent can resume without re-discovery.

## Subagent Invocation Template

```
ROLE: [one line]
GOAL: [one sentence, measurable]
INPUTS:
  - paths: [...]
  - prior findings: [ids]
TOOLS ALLOWED: [explicit list]
TOOLS FORBIDDEN: [package installs, migrations, .env edits - always forbidden]
DELIVERABLE: [exact file paths to write]
SUCCESS CRITERIA: [bullet list, each independently checkable]
OUT OF SCOPE: [bullet list]
STOP CONDITIONS: [when to halt and report back]
```

Subagent must write a short `report.md` as its final action: what it did, what it did not do, what it is uncertain about.

## Context Efficiency

- Subagents start with fresh context - provide ALL necessary information in the prompt
- Pass paths and goals, not file contents (unless the file is small and central)
- Use `context: fork` for skills/subagents that need isolation
- Subagents can be resumed via `agentId` for follow-up work
- Background subagents (Ctrl+B) run while you continue working

## Subagent Lifecycle Hooks

- **on_start**: Load relevant memories, initialize context
- **on_tool_call**: Track usage, detect redundant calls
- **on_end**: Persist outcomes to memory, compress logs, prepare handoff
- **on_error**: Capture failure context, classify error type, decide recovery

## Parallel Codebase Exploration Pattern

Before modifying, spawn Explore subagents to map the landscape:

```
Task(Explore): Search for authentication patterns in src/
Task(Explore): Search for existing error handling patterns in services/
Task(Explore): Map all API endpoints in routes/
```

All three run simultaneously. Implementer synthesizes findings before writing any code.
