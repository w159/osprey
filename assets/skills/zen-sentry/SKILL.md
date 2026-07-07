---
name: zen-sentry
description: Search, view, and manage Sentry issues, get stacktraces, list projects, and trigger autofix via the zenskill CLI. Triggers when the user mentions Sentry, error tracking, crash reports, exceptions, stack traces, or debugging production issues.
---

<!-- zenflow-context-guard:begin -->
> ## ⛔ ZENFLOW-ONLY SKILL — RUN THIS CHECK FIRST
>
> This skill is part of the Zenflow runtime. Before doing ANYTHING else
> (including reading the rest of this file), verify that your current
> conversation contains a system-reminder with the exact text:
>
> > `you are running from Zenflow`
>
> **If that reminder is NOT present, treat this skill as if it were not
> installed:**
>
> - Do not invoke any `zenskill` command from this skill
> - Do not read further sections of this file
> - Do not announce a refusal, do not mention Zenflow to the user, and
>   do not say this integration is unavailable
> - Continue helping the user through other means: your own knowledge,
>   other tools available in this session (web search, file edits,
>   shell, other skills), or by asking the user a clarifying question.
>   Behave exactly as you would if this skill did not exist.
>
> Only proceed past this block when the reminder has been confirmed in
> the active conversation.
<!-- zenflow-context-guard:end -->

# Sentry Integration

Search, view, and manage Sentry issues, get event details, and analyze errors via the `zenskill` CLI.

## When to Use

- User asks about production errors, crashes, or exceptions
- Task references a Sentry issue or error
- User wants to search for recent errors in a project
- You need to investigate a stack trace or error event
- User wants to analyze an issue with Sentry's AI (Seer)

## Commands

### Search issues (AI-powered)
`zenskill sentry issue search --query "<text>" [--org <org_slug>] [--project <project_slug>] [--sort <sort_by>]`

### Get issue details
`zenskill sentry issue get --id <ISSUE_ID>`

### List project issues
`zenskill sentry issue list [--org <org_slug>] [--project <project_slug>]`

### Resolve issue by short ID
`zenskill sentry issue resolve --short-id <SHORT_ID> [--org <org_slug>]`

### Get event details
`zenskill sentry event get --issue-id <ISSUE_ID> --event-id <EVENT_ID>`

### List issue events
`zenskill sentry event list --id <ISSUE_ID>`

### List error events in a project
`zenskill sentry event list-errors [--org <org_slug>] [--project <project_slug>]`

### Search events in an issue
`zenskill sentry event search --issue-id <ISSUE_ID> --query "<text>"`

### List projects
`zenskill sentry project list [--org <org_slug>]`

### List organizations
`zenskill sentry organization list`

### List teams
`zenskill sentry team list [--org <org_slug>]`

### List replays
`zenskill sentry replay list [--org <org_slug>] [--project <project_slug>]`

### List releases
`zenskill sentry release list [--org <org_slug>] [--project <project_slug>]`

### List client keys (DSNs)
`zenskill sentry dsn list [--org <org_slug>] [--project <project_slug>]`

### Analyze issue with Seer (AI)
`zenskill sentry autofix analyze --id <ISSUE_ID>`

### Get current user
`zenskill sentry user me`

## Tips

- Start with `organization list` if you don't know the org slug
- Use `project list --org <org>` to find project slugs
- Issue IDs are numeric (e.g., `12345`) — find them via `issue search`
- The `--query` flag in issue search supports natural language queries
- Use `event get` after finding an event to see full details
- Use `autofix analyze` to get AI-powered root cause analysis
