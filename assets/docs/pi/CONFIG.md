# Pi (Earendil Works) Configuration

**Home:** `~/.pi/agent/`  
**Docs:** `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/README.md`

## Directory Structure

```
~/.pi/agent/
├── agents/          # Custom subagent definitions (.md)
├── AGENTS.md        # Global instructions loaded at startup
├── settings.json    # User settings
├── models.json      # Custom model/provider definitions
├── mcp.json         # MCP server configurations
├── mcp-cache.json   # MCP tool cache
├── mcp-npx-cache.json  # NPX MCP cache
├── npm/             # Local npm packages
├── sessions/        # Session data
├── bin/             # Binary tools
├── auth.json        # Auth tokens
└── run-history.jsonl  # Session history
```

## Key Configuration: `settings.json`

Pi settings use a JSON configuration system.

## MCP Configuration: `mcp.json`

```json
{
  "mcpServers": {
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp"]
    },
    "serena": {
      "command": "uvx",
      "args": ["serena-agent"]
    }
  }
}
```

## Extensions
Pi supports custom extensions located in the extensions directory. Extensions can add:
- Custom UI
- Tools
- Providers/models
- Commands

## Symlink Compatibility for Pi
Pi's directory structure uses actual files, not symlinks. However, Pi reads from its configuration directories at startup and uses file watchers, so symlinks should work for most static content (agents, skills, rules).

## Integration Points for agentic-tools
- `~/.pi/agent/agents` → link to agentic-tools/agents/  
- `~/.pi/agent/mcp.json` → could reference centralized MCP configs
- `~/.pi/agent/models.json` → could use centralized model list
