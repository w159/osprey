# Aider Configuration

**Config Files:** `.aider.conf.yml` (home/project), `.aiderrc`  
**Repo:** https://github.com/Aider-AI/aider (cloned at `docs/aider/repo/`)  
**Docs:** https://aider.chat/docs/config.html

## Directory Structure

```
~/.aider.conf.yml      # Global config
.aider.conf.yml        # Project config
.aiderrc               # Alternative config file
.aider/                # Project-specific data
```

## Key Configuration: `.aider.conf.yml`

```yaml
model: anthropic/claude-sonnet-4-20250514
dark-mode: true
git: true
auto-commits: false
edit-format: diff
map-tokens: 1024

# Read-only files for context
read:
  - AGENTS.md
  - docs/*.md
```

## Integration Points for agentic-tools
- Aider uses single YAML config files
- Can read AGENTS.md for instructions
- MCP support is limited
