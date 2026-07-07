#!/usr/bin/env bash
set -euo pipefail

BASE="https://code.claude.com/docs/en"
ROOT="/Users/jerry/Library/Mobile Documents/com~apple~CloudDocs/Coding/agentic-tools/docs/claude-code"
cd "$ROOT"

MANIFEST="$(mktemp)"

emit() {
  local folder="$1"; shift
  for slug in "$@"; do
    echo "${BASE}/${slug}.md|${folder}/${slug}.md" >> "$MANIFEST"
  done
}

emit getting-started \
  overview quickstart setup how-claude-code-works features-overview \
  best-practices common-workflows glossary

emit ide-and-surfaces \
  platforms vs-code jetbrains chrome desktop desktop-quickstart \
  desktop-scheduled-tasks claude-code-on-the-web web-quickstart slack \
  computer-use voice-dictation fullscreen terminal-config interactive-mode \
  keybindings statusline remote-control

emit features \
  agents sub-agents agent-teams agent-view workflows skills hooks hooks-guide \
  mcp plugins plugins-reference plugin-marketplaces plugin-dependencies \
  plugin-hints discover-plugins commands checkpointing worktrees sessions \
  context-window memory output-styles goal code-review prompt-library channels \
  channels-reference deep-links routines scheduled-tasks fast-mode \
  large-codebases sandboxing sandbox-environments ultraplan ultrareview

emit configuration \
  settings env-vars model-config cli-reference auto-mode-config debug-your-config \
  permissions permission-modes claude-directory

emit deployment \
  admin-setup authentication third-party-integrations amazon-bedrock \
  google-vertex-ai microsoft-foundry claude-platform-on-aws llm-gateway \
  network-config devcontainer managed-mcp server-managed-settings \
  github-actions github-enterprise-server gitlab-ci-cd

emit administration \
  analytics monitoring-usage costs prompt-caching champion-kit communications-kit

emit security-and-compliance \
  security security-guidance data-usage legal-and-compliance zero-data-retention

emit reference \
  tools-reference errors troubleshooting troubleshoot-install changelog

emit agent-sdk headless

for slug in agent-loop claude-code-features cost-tracking custom-tools \
  file-checkpointing hooks hosting mcp migration-guide modifying-system-prompts \
  observability overview permissions plugins python quickstart secure-deployment \
  session-storage sessions skills slash-commands streaming-output \
  streaming-vs-single-mode structured-outputs subagents todo-tracking tool-search \
  typescript typescript-v2-preview user-input; do
  echo "${BASE}/agent-sdk/${slug}.md|agent-sdk/${slug}.md" >> "$MANIFEST"
done

echo "${BASE}/whats-new/index.md|whats-new/index.md" >> "$MANIFEST"
for wk in 2026-w13 2026-w14 2026-w15 2026-w16 2026-w17 2026-w18 2026-w19 2026-w20; do
  echo "${BASE}/whats-new/${wk}.md|whats-new/${wk}.md" >> "$MANIFEST"
done

echo "Manifest lines: $(wc -l < "$MANIFEST")"

# Create folders
for f in getting-started ide-and-surfaces features configuration deployment \
  administration security-and-compliance reference agent-sdk whats-new; do
  mkdir -p "$f"
done

# Download in parallel, capturing HTTP status; log failures
FAILLOG="$(mktemp)"
download_one() {
  local line="$1"
  local url="${line%%|*}"
  local dest="${line##*|}"
  local code
  code=$(curl -sL -w '%{http_code}' -o "$dest" "$url")
  if [ "$code" != "200" ]; then
    echo "FAIL $code $url -> $dest"
  fi
}
export -f download_one
export FAILLOG

cat "$MANIFEST" | xargs -P 8 -I {} bash -c 'download_one "$@"' _ {} | tee "$FAILLOG"

echo "=== DONE. Failures: $(grep -c FAIL "$FAILLOG" 2>/dev/null || echo 0) ==="
echo "Total files written:"
find getting-started ide-and-surfaces features configuration deployment administration security-and-compliance reference agent-sdk whats-new -name '*.md' | wc -l
