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

## Symlink Compatibility
Codex supports symlinks for:
- `agents/` → symlink works
- `commands/` → symlink works  
- `hooks/` → symlink works
- `skills/` and `plugins/` → not yet symlinked in your config

## Integration Points for agentic-tools
- `~/.codex/agents` → link to agentic-tools/agents/
- `~/.codex/commands` → link to agentic-tools/commands/
- `~/.codex/hooks` → link to agentic-tools/hooks/
- `~/.codex/skills` → link to agentic-tools/skills/ (needs adding)
- `~/.codex/plugins` → link to agentic-tools/plugins/ (needs adding)
