# Cursor Configuration

**Home:** `~/.cursor/` (settings), `.cursor/rules/` (project rules)  
**Docs:** https://cursor.com/docs

## Directory Structure

```
~/.cursor/
├── settings.json    # User-level settings
├── mcp.json         # MCP server configs

.cursor/
├── rules/           # Project rules (.mdc format)
│   ├── global.mdc   # Global project rules
│   └── *.mdc        # Named rule files
└── skills/          # Custom skills
```

## Rule Format (.mdc)

```yaml
---
description: Rule description
globs: ["**/*.ts", "**/*.tsx"]
version: 1.0.0
alwaysApply: true
---
# Rule Title

Rule content in markdown...

## Integration Points for agentic-tools
- Cursor rules can be centralized in agentic-tools/
- MCP configs can be shared
- Skills can be shared
