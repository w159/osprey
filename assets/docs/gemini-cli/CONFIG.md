# Gemini CLI Configuration

**Home:** `~/.gemini/`  
**Repo:** https://github.com/google-gemini/gemini-cli (cloned at `docs/gemini-cli/repo/`)

## Directory Structure

```
~/.gemini/
├── settings.json     # User configuration
├── mcp.json          # MCP server configurations
└── history/          # Session history
```

## MCP Configuration

Gemini CLI supports MCP servers via `mcp.json`:
```json
{
  "mcpServers": {
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp"]
    }
  }
}
```

## Integration Points for agentic-tools
- MCP configs can be centralized
- Settings can reference shared resources
