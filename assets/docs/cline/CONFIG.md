# Cline Configuration

**Home:** `~/.cline/`  
**Repo:** https://github.com/cline/cline (cloned at `docs/cline/repo/`)  
**Docs:** https://docs.cline.bot

## Directory Structure

```
~/.cline/
├── mcp_settings.json   # MCP server configuration
├── cline_mcp_settings.json  # Alternative MCP config
└── tasks/              # Task history
```

## MCP Configuration: `mcp_settings.json`

```json
{
  "mcpServers": {
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp"],
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

## Integration Points for agentic-tools
- MCP configs can be centralized
- Cline uses VS Code extension, configs are JSON-based
