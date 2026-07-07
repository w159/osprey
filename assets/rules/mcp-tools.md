# MCP Tools

Skipping an applicable tool is a defect, not an efficiency. These servers exist for a reason - use them.

## Tool Selection Matrix

| Tool | Use It For | Mandatory When |
|---|---|---|
| **Sequential Thinking** | Multi-step planning, risk surfacing, architectural decomposition | Path is not obvious; 3+ interdependent changes |
| **Context7** | Library/framework docs before using any unfamiliar API | Any third-party library, SDK, or framework |
| **Microsoft Learn / Docs** | Graph, Entra, Intune, M365, Azure, PowerShell, .NET | Anything touching Microsoft services |
| **Serena** | Codebase navigation, symbol-level edits, shell commands, memory | Real project work with actual files |
| **Codex** | Second opinion on tricky implementations | Two failed attempts at same issue |
| **context-mode** | Large command output, log analysis, web fetching | Commands producing 20+ lines; any WebFetch |
| **Fireflies** | Meeting transcripts for project context | User references a meeting or "what we discussed" |
| **Asana** | Henssler task/project context, creating/updating tasks | Any task tracking request |
| **Graphify** | Generating visualizations, diagrams, charts from data or code | User says "diagram," "chart," "visualize," or "graph" |
| **claude-mem** | Persistent cross-session memory beyond Serena | Storing decisions, patterns, context that survives project switches |

## Serena - Primary Code Tool

Use Serena for all real project work. Do not read whole files when a symbol lookup works.

### Tool Selection Within Serena

| Task | Tool |
|---|---|
| Understand a file structure | `get_symbols_overview` - never `read_file` for exploration |
| Find a specific function or class | `find_symbol` |
| Find where something is used | `find_referencing_symbols` |
| Search for a pattern across the codebase | `search_for_pattern` |
| Edit a function or class body | `replace_symbol_body` |
| Add a new function after an existing one | `insert_after_symbol` |
| Add a new function before an existing one | `insert_before_symbol` |
| Bulk text replacement | `replace_regex` |
| Run tests or shell commands | `execute_shell_command` |
| Store a decision or pattern | `write_memory` |
| Retrieve previous context | `read_memory` |
| Validate task is on track | `think_about_task_adherence` |
| Validate task is complete | `think_about_whether_you_are_done` |
| Approaching context limit | `prepare_for_new_conversation` |

### Serena Micro-Playbook

```
get_symbols_overview (map structure)
  -> find_symbol (locate target)
  -> replace_symbol_body or insert_after_symbol (apply change)
  -> execute_shell_command (run tests)
  -> write_memory (record outcome)
  -> think_about_whether_you_are_done
```

### Memory Format

```
[Type: Decision | Pattern | Error | Constraint]
[Context: ProjectX/FeatureY | Library: foo v2.1]
[Summary: <20 words]
[Details: bullet points]
[References: file:line, doc_url]
```

## context-mode - Context Window Protection

Use instead of raw Bash for anything producing large output.

| Do This | Not This | When |
|---|---|---|
| `ctx_batch_execute` | Bash | Commands producing 20+ lines |
| `ctx_execute_file` | Read | Analysis tasks on files |
| `ctx_fetch_and_index` | WebFetch | Fetching web content |
| Bash | - | git, mkdir, rm, mv, navigation only |

## Context7 - Documentation Enforcement

No implementation begins before relevant docs are consulted. This is non-optional even for "common" libraries.

```
resolve-library-id(libraryName) -> get-library-docs(id, topic, tokens)
```

- Resolve first, then fetch with a focused topic - never fetch entire corpus
- Cache the library ID in local context to avoid redundant resolution
- For parallel research: spawn multiple subagents, each resolving/fetching a different library

## Microsoft Learn / Docs

Trigger whenever the work touches Azure, .NET, Windows, Power Platform, or any Microsoft-hosted service - even if Context7 already surfaced something.

```
microsoft_docs_search(query) -> microsoft_docs_fetch(url) -> microsoft_code_sample_search(query)
```

Extract prerequisites, CLI commands, throttling limits, and auth requirements before coding.

## Sequential Thinking

Required for:
- Planning subagent decomposition
- Comparing multiple solution paths
- Architectural decisions
- Post-failure root cause analysis

Parameters worth using: `isRevision` when reconsidering a previous thought, `branchFromThought` when exploring an alternative, `needsMoreThoughts` when the scope grows.

## Codex - Expert Delegation

**Trigger conditions (check on every message):**

| Signal | Expert |
|---|---|
| Architecture or design decision | Architect |
| Two or more failed fix attempts on same issue | Architect |
| Vague or ambiguous requirements | Scope Analyst |
| "Review this plan" or "validate approach" | Plan Reviewer |
| "Review this code" or "find issues" | Code Reviewer |
| Security concerns | Security Analyst |

Read the expert prompt from `${CLAUDE_PLUGIN_ROOT}/prompts/[expert].md` before calling. Build a 7-section prompt: TASK, EXPECTED OUTCOME, CONTEXT, CONSTRAINTS, MUST DO, MUST NOT DO, OUTPUT FORMAT. Never show the raw Codex response - synthesize and apply judgment.

## Graphify

Invoke when the user asks for anything visual: diagrams, flowcharts, architecture charts, data visualizations. Also invoke proactively when a complex system or flow would be clearer as a diagram than prose.

```
/graphify [description of what to visualize]
```

## claude-mem

Stores persistent memory across sessions, beyond what Serena's per-project memory covers. Use for:
- Decisions that apply across multiple projects
- Personal preferences and patterns
- Cross-project architectural patterns
- Lessons learned that should survive project switches

## Parallel Research Pattern

When multiple libraries or services need research, spawn parallel subagents - do not do them sequentially:

```
[Include all Task tool calls in a single message]
Task: Research React 18 patterns via Context7
Task: Research Azure Functions via Microsoft Docs
Task: Research PostgreSQL best practices via Context7
```
