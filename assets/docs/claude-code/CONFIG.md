# Claude Code Configuration

**Home:** `~/.claude/`  
**Repo:** https://github.com/anthropics/claude-code (partial SDK/tools)  
**Docs:** https://docs.anthropic.com/en/docs/claude-code/overview

## Directory Structure

```
~/.claude/
├── agents/          # Custom subagent definitions (.md files)
├── commands/        # Slash commands (flat .md files, deprecated in favor of skills/)
├── skills/          # Custom skills (<name>/SKILL.md)
├── hooks/           # Event handlers (PreToolUse, PostToolUse, Stop, etc.)
├── plugins/         # Plugin management (marketplaces, cache, installed)
├── settings.json    # User-level settings
├── settings.local.json # Local-only project settings
├── CLAUDE.md        # Memory/context file loaded at startup
├── .claude/         # Project-level (in repo root)
│   ├── settings.json    # Shared project settings
│   └── settings.local.json  # Personal project settings
```

## Key Files

### `settings.json` (user/project/managed)
```json
{
  "permissions": {
    "allow": ["Bash(*)", "Read(*)", "Write(*)"],
    "deny": ["Read(./.env)", "Read(./secrets/**)"]
  },
  "model": "claude-sonnet-4-5",
  "enableAllProjectMcpServers": true,
  "enabledPlugins": {
    "context-mode@context-mode": true
  }
}
```

### Plugin Structure
```
my-plugin/
├── .claude-plugin/plugin.json  # Manifest
├── skills/<name>/SKILL.md      # Skills
├── agents/<name>.md            # Custom agents
├── hooks/<name>.json           # Event hooks
├── commands/<name>.md          # Slash commands (legacy)
└── settings.json               # Default plugin settings
```

### MCP Configuration
- **User scope:** `~/.claude/mcp.json` or `~/.claude/.mcp.json`
- **Project scope:** `.mcp.json` (project root)
- **Local scope:** `.mcp.local.json`
- Managed via `/mcp` command or direct JSON editing

## Symlink Compatibility
Claude Code supports symlinks for:
- `agents/` → symlink target works
- `commands/` → symlink target works
- `skills/` → symlink target works
- `hooks/` → symlink target works
- `plugins/` → symlink partially works (marketplace cache needs local)

## Integration Points for agentic-tools
- `~/.claude/agents` → link to agentic-tools/agents/
- `~/.claude/commands` → link to agentic-tools/commands/
- `~/.claude/hooks` → link to agentic-tools/hooks/
- `~/.claude/plugins` → link to agentic-tools/plugins/
- `~/.claude/skills` → link to agentic-tools/skills/
