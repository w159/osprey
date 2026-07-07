#!/usr/bin/env bash
# SessionStart hook — short, accurate reminder of MCP tools available this
# session. Behavioral rules live in ~/.claude/CLAUDE.md (the contract);
# this only surfaces tool names so they actually get used.

cat <<'EOF'
=== MCP TOOLS AVAILABLE (verify names before calling) ===
  mcp__serena__*                            symbol-level code nav & edits
  mcp__plugin_context7_context7__*          library / framework docs
  mcp__microsoft-docs__*                    Azure / .NET / M365 / Entra docs
  mcp__sequentialthinking__sequentialthinking   multi-step planning
  mcp__codex__codex                         GPT expert delegation
  mcp__plugin_context-mode_context-mode__*  large-output sandbox (>20-line cmds, web fetch)
  mcp__gcloud__run_gcloud_command           GCP operations
Skills: invoke via the Skill tool when one matches (>1% fit).
=== END ===
EOF
