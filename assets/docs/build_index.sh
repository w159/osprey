#!/usr/bin/env bash
set -euo pipefail
ROOT="/Users/jerry/Library/Mobile Documents/com~apple~CloudDocs/Coding/agentic-tools/docs/claude-code"
cd "$ROOT"
OUT="README.md"

# Extract H1 title from a file
title_of() { grep -m1 '^# ' "$1" | sed 's/^# //'; }
# Extract the description: first blockquote line AFTER the H1 (skip the doc-index banner)
desc_of() {
  awk '
    /^# / { seen=1; next }
    seen && /^> / { sub(/^> /,""); print; exit }
  ' "$1"
}

{
  echo "# Claude Code Documentation"
  echo
  echo "A local mirror of the official Claude Code documentation (\`code.claude.com/docs/en\`),"
  echo "rebuilt as Markdown files organized by topic. Each page is the canonical \`.md\` source."
  echo
  echo "Last synced: 2026-05-29 · 142 pages"
  echo
  echo "## Sections"
  echo
} > "$OUT"

declare -a ORDER=(
  "getting-started:Getting Started"
  "ide-and-surfaces:IDEs & Surfaces"
  "features:Features"
  "configuration:Configuration"
  "agent-sdk:Agent SDK"
  "deployment:Deployment & Providers"
  "administration:Administration & Adoption"
  "security-and-compliance:Security & Compliance"
  "reference:Reference"
  "whats-new:What's New"
)

# TOC
for entry in "${ORDER[@]}"; do
  folder="${entry%%:*}"; label="${entry##*:}"
  anchor=$(echo "$label" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]\+/-/g; s/^-//; s/-$//')
  echo "- [$label](#$anchor)" >> "$OUT"
done
echo >> "$OUT"

for entry in "${ORDER[@]}"; do
  folder="${entry%%:*}"; label="${entry##*:}"
  echo "## $label" >> "$OUT"
  echo >> "$OUT"
  # list files sorted, index.md first for whats-new
  for f in $(ls "$folder"/*.md | sort); do
    base="$(basename "$f")"
    t="$(title_of "$f")"; [ -z "$t" ] && t="$base"
    d="$(desc_of "$f")"
    if [ -n "$d" ]; then
      echo "- [**$t**]($folder/$base) — $d" >> "$OUT"
    else
      echo "- [**$t**]($folder/$base)" >> "$OUT"
    fi
  done
  echo >> "$OUT"
done

echo "Wrote $OUT ($(wc -l < "$OUT") lines)"
