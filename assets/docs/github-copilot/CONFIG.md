# GitHub Copilot Configuration

**Project Config:** `.github/copilot/`  
**VS Code:** `.vscode/settings.json` copilot extensions  
**Docs:** https://docs.github.com/en/copilot

## Directory Structure

```
.github/copilot/
├── instructions.md   # Custom instructions
├── mcp.json         # MCP server configuration
├── agents/          # Custom agent definitions
└── prompts/         # Custom prompt templates
```

## Key Configuration: `instructions.md`

```markdown
You are an expert developer. Follow these guidelines:
- Use TypeScript for all new code
- Write tests before implementation
- Follow the project's ESLint configuration
```

## MCP Configuration: `mcp.json`

```json
{
  "servers": {
    "context7": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp"]
    }
  }
}
```

## Integration Points for agentic-tools
Copilot's config is project-scoped by default. Agentic-tools can provide:
- Shared `instructions.md` template
- Centralized MCP configurations to copy into `.github/copilot/mcp.json`
- Agent definitions
