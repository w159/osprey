---
name: orc-sync
description: Build and install the curated .agents source of truth into Claude, Codex, and Copilot runtime directories.
---

Run:

```bash
python3 /Users/jerry/.agents/scripts/agent_assets.py --validate --install
```

This projects the active registry into:

- `~/.claude/agents` and `~/.claude/skills`
- `~/.codex/agents` and `~/.codex/skills`
- `~/.copilot/agents` and `~/.copilot/skills`

Do not hand-edit generated target files. Change `/Users/jerry/.agents/registry/active.json` or the source assets under `/Users/jerry/.agents`, then sync again.
