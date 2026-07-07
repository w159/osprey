# OpenAI Codex Configuration

**Home:** `~/.codex/`  
**Docs:** https://platform.openai.com/docs/guides/codex

## Directory Structure

```
~/.codex/
├── agents/          # Custom agent definitions (.md files)
├── commands/        # Slash commands (.md files)
├── hooks/           # Event hooks (SessionStart, PostToolUse, etc.)
├── config.toml      # Main configuration file (TOML format)
├── hooks.json       # Hook definitions
├── AGENTS.md        # Global instructions loaded at startup
└── .codex-global-state.json  # Internal state
```

## Key Configuration: `config.toml`

```toml
approval_policy = "on-request"
model = "gpt-5.5"
model_provider = "openai"
model_reasoning_effort = "medium"
model_reasoning_summary = "concise"
sandbox_mode = "workspace-write"

[agents]
job_max_runtime_seconds = 1800
max_depth = 2
max_threads = 6

[features]
hooks = true
memories = true
multi_agent = true
```

## Hook Configuration: `hooks.json`

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": ".*",
        "hooks": [
          {
            "type": "command",
            "command": "bash $HOME/.codex/hooks/session_bootstrap.sh"
          }
        ]
      }
    ]
  }
}
```

## MCP Configuration
Codex uses `.codex/mcp.json` or inline in `config.toml`:
```toml
[mcp.servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
```

## Symlink Compatibility (verified against official docs, 2026-07)
- `prompts/` → symlink works; flat `*.md` files only, subdirectories are NOT
  scanned (docs: developers.openai.com/codex/custom-prompts — deprecated in
  favor of skills but still loaded). There is no `~/.codex/commands/` dir.
- `hooks/` → symlink works as the conventional scripts dir; the discovered
  surface is `~/.codex/hooks.json` (or `[hooks]` in config.toml). Hooks are
  enabled by default (docs: developers.openai.com/codex/hooks).
- `skills/` → symlink works; SKILL.md format is Claude-compatible
  (docs: developers.openai.com/codex/skills).
- `rules/` → do NOT link markdown here. `~/.codex/rules/*.rules` is Starlark
  execpolicy (command permission rules), parsed by
  `codex execpolicy check` (docs: developers.openai.com/codex/rules).
- `plugins/` → do NOT link. Codex plugins are marketplace-based
  (`codex plugin add`, `codex plugin marketplace add <local path|git>`), state
  lives in config.toml; the on-disk cache location is undocumented
  (docs: developers.openai.com/codex/plugins). To share the osprey plugin
  library, register the workspace as a local marketplace instead.

## Integration Points for osprey
- `~/.codex/prompts` → link to assets/commands/ (osprey defaultLink)
- `~/.codex/hooks` → link to assets/hooks/ (osprey defaultLink)
- `~/.codex/AGENTS.md` → link to assets/AGENTS.md (osprey defaultLink)
- `~/.codex/skills` → selective per-skill links (osprey registry)
- `~/.codex/agents` → rendered TOML from assets/agents/*.md (osprey renderer)
